import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import { isIP } from "node:net";
import type { FetchErrorKind } from "./classify.js";
import { strictAddressPolicy, type AddressPolicy } from "./ssrf.js";

/**
 * The only code in the product that opens a socket. One request, no redirects, no cookies, no
 * credentials, no compression, a hard size cap and a hard timeout. Every address a name resolves to
 * is checked against the address policy BEFORE connecting, and the connection uses exactly the
 * addresses that were checked, so a name cannot be rebound to a private address between the check
 * and the connect.
 */

export class TransportError extends Error {
  constructor(
    readonly kind: FetchErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "TransportError";
  }
}

export interface TransportRequest {
  url: URL;
  method: "HEAD" | "GET";
  timeoutMs: number;
  maxBytes: number;
  signal?: AbortSignal;
}

export interface TransportResponse {
  status: number;
  /** Lowercase header names. */
  headers: Record<string, string>;
  /** Up to `maxBytes` of the body (GET only), decoded as UTF-8. */
  body: string;
  truncated: boolean;
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

type Addr = { address: string; family: number };
type Resolve = (hostname: string, cb: (err: Error | null, addresses?: Addr[]) => void) => void;

const defaultResolve: Resolve = (hostname, cb) =>
  dns.lookup(hostname, { all: true, verbatim: true }, (err, addresses) => cb(err, addresses));

const blockedError = (message: string): NodeJS.ErrnoException =>
  Object.assign(new Error(message), { code: "EBLOCKED" });

/** A `lookup` function for http(s).request that refuses names resolving to forbidden addresses. */
export function createGuardedLookup(policy: AddressPolicy, resolve: Resolve = defaultResolve) {
  return (
    hostname: string,
    options: { all?: boolean } | undefined,
    cb: (err: NodeJS.ErrnoException | null, address?: string | Addr[], family?: number) => void,
  ): void => {
    resolve(hostname, (err, addresses) => {
      if (err) return cb(err);
      if (!addresses || addresses.length === 0) {
        return cb(Object.assign(new Error(`No address for ${hostname}`), { code: "ENOTFOUND" }));
      }
      if (addresses.some((a) => !policy(a.address, hostname))) {
        return cb(blockedError(`${hostname} resolves to a private or local address`));
      }
      if (options?.all) return cb(null, addresses);
      const first = addresses[0] as Addr;
      cb(null, first.address, first.family);
    });
  };
}

function mapError(err: unknown): TransportError {
  if (err instanceof TransportError) return err;
  const code = (err as NodeJS.ErrnoException | undefined)?.code ?? "";
  const message = err instanceof Error ? err.message : String(err);
  if (code === "EBLOCKED") return new TransportError("blocked", message);
  if (code === "ENOTFOUND") return new TransportError("dns-notfound", message);
  if (code === "EAI_AGAIN" || code === "EAI_FAIL" || code === "EAI_NODATA")
    return new TransportError("dns-other", message);
  if (code === "ECONNREFUSED") return new TransportError("refused", message);
  if (code === "ECONNRESET" || code === "EPIPE" || code === "ECONNABORTED")
    return new TransportError("reset", message);
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT")
    return new TransportError("timeout", message);
  if (
    /^(ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|UNABLE_TO_|SELF_SIGNED|HOSTNAME_MISMATCH|EPROTO)/.test(code)
  ) {
    return new TransportError("tls", message);
  }
  return new TransportError("other", message);
}

export interface HttpTransportOptions {
  /** Defaults to the strict policy. Only tests widen it. */
  addressPolicy?: AddressPolicy;
  resolve?: Resolve;
}

const USER_AGENT = "EmailPreFlightQA/0.1 (link check; no cookies)";

export function createHttpTransport(options: HttpTransportOptions = {}): Transport {
  const policy = options.addressPolicy ?? strictAddressPolicy;
  const lookup = createGuardedLookup(policy, options.resolve);

  return (req) =>
    new Promise<TransportResponse>((resolve, reject) => {
      const url = new URL(req.url.href);
      url.username = "";
      url.password = "";
      const bareHost = url.hostname.replace(/^\[|\]$/g, "");
      if (isIP(bareHost) !== 0 && !policy(bareHost, bareHost)) {
        return reject(new TransportError("blocked", `${bareHost} is a private or local address`));
      }

      let settled = false;
      let request: http.ClientRequest | undefined;
      const finish = (fn: () => void): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        req.signal?.removeEventListener("abort", onAbort);
        fn();
      };
      const fail = (err: unknown): void => finish(() => reject(mapError(err)));
      const timer = setTimeout(() => {
        const e = new TransportError("timeout", "The request took too long.");
        finish(() => reject(e));
        request?.destroy();
      }, req.timeoutMs);
      const onAbort = (): void => {
        finish(() => reject(new TransportError("timeout", "The check was cancelled.")));
        request?.destroy();
      };
      if (req.signal?.aborted) return onAbort();
      req.signal?.addEventListener("abort", onAbort, { once: true });

      const mod = url.protocol === "https:" ? https : http;
      try {
        request = mod.request(url, {
          method: req.method,
          agent: false,
          lookup: lookup as never,
          headers: {
            "User-Agent": USER_AGENT,
            Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
            "Accept-Encoding": "identity",
            Connection: "close",
          },
        });
      } catch (err) {
        return fail(err);
      }

      request.on("error", fail);
      request.on("response", (res) => {
        const headers: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (k === "set-cookie" || v === undefined) continue;
          headers[k.toLowerCase()] = Array.isArray(v) ? v.join(", ") : v;
        }
        const status = res.statusCode ?? 0;
        const encoded = (headers["content-encoding"] ?? "identity") !== "identity";
        if (req.method === "HEAD" || encoded) {
          finish(() => resolve({ status, headers, body: "", truncated: false }));
          res.destroy();
          return;
        }
        const chunks: Buffer[] = [];
        let bytes = 0;
        res.on("data", (chunk: Buffer) => {
          chunks.push(chunk);
          bytes += chunk.length;
          if (bytes >= req.maxBytes) {
            const body = Buffer.concat(chunks).subarray(0, req.maxBytes).toString("utf8");
            finish(() => resolve({ status, headers, body, truncated: true }));
            res.destroy(); // after settling, so the resulting abort is ignored
          }
        });
        res.on("end", () =>
          finish(() =>
            resolve({
              status,
              headers,
              body: Buffer.concat(chunks).toString("utf8"),
              truncated: false,
            }),
          ),
        );
        res.on("error", fail);
        res.on("aborted", () => fail(Object.assign(new Error("aborted"), { code: "ECONNRESET" })));
      });
      request.end();
    });
}
