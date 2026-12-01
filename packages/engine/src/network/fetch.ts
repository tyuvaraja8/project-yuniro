import type { FetchErrorKind, FetchObservation } from "./classify.js";
import { captureLanding } from "./landing.js";
import { checkTarget, type AddressPolicy } from "./ssrf.js";
import { TransportError, type Transport, type TransportResponse } from "./transport.js";

/**
 * Fetches one link the way SPEC section 9 describes: HEAD first and a GET only when it is needed
 * (the site rejected HEAD, or the final page is html and we want its title for the landing
 * capture), redirects followed by hand so every hop is re-checked against the safety rules, one
 * retry on a network error or a 5xx, and no credentials. It reports what it saw; classifying that
 * into a link state is `classifyOutcome`'s job.
 */

export interface FetchDeps {
  transport: Transport;
  policy?: AddressPolicy;
  allowedPorts?: readonly number[];
  timeoutMs: number;
  maxBytes: number;
  redirectLimit: number;
  signal?: AbortSignal;
}

export interface FetchResult {
  observation: Omit<FetchObservation, "resolverHealthy">;
  /** True when something answered or at least accepted a connection, so the network works. */
  networkEvidence: boolean;
}

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const RETRY_KINDS = new Set<FetchErrorKind>(["timeout", "reset", "refused", "dns-other", "other"]);
const EVIDENCE_KINDS = new Set<FetchErrorKind>(["refused", "reset", "tls"]);
const SNIPPET_CHARS = 2000;

type Attempt =
  { res: TransportResponse; err?: undefined } | { err: TransportError; res?: undefined };

export async function fetchLink(rawUrl: string, deps: FetchDeps): Promise<FetchResult> {
  let evidence = false;
  const hops: string[] = [];
  const visited = new Set<string>();
  const targetOptions = {
    ...(deps.policy ? { policy: deps.policy } : {}),
    ...(deps.allowedPorts ? { allowedPorts: deps.allowedPorts } : {}),
  };

  const done = (extra: Partial<FetchResult["observation"]>, finalUrl: string): FetchResult => ({
    observation: {
      requestedUrl: rawUrl,
      hops,
      finalUrl: hops.length === 0 ? rawUrl : finalUrl,
      ...extra,
    },
    networkEvidence: evidence,
  });
  const failed = (kind: FetchErrorKind, finalUrl: string): FetchResult =>
    done({ error: { kind } }, finalUrl);

  const attempt = async (url: URL, method: "HEAD" | "GET"): Promise<Attempt> => {
    let last: TransportError | undefined;
    for (let i = 0; i < 2; i++) {
      if (deps.signal?.aborted) return { err: new TransportError("timeout", "cancelled") };
      try {
        const res = await deps.transport({
          url,
          method,
          timeoutMs: deps.timeoutMs,
          maxBytes: deps.maxBytes,
          ...(deps.signal ? { signal: deps.signal } : {}),
        });
        evidence = true;
        return { res };
      } catch (e) {
        last = e instanceof TransportError ? e : new TransportError("other", String(e));
        if (EVIDENCE_KINDS.has(last.kind)) evidence = true;
        if (!RETRY_KINDS.has(last.kind)) break;
      }
    }
    return { err: last as TransportError };
  };

  const isRedirect = (r: TransportResponse): boolean =>
    REDIRECTS.has(r.status) && Boolean(r.headers.location);
  const isHtmlish = (r: TransportResponse): boolean => {
    const type = r.headers["content-type"] ?? "";
    return type === "" || /html/i.test(type);
  };

  /** HEAD, then GET when HEAD was rejected or the landing page is wanted. */
  const probe = async (url: URL): Promise<Attempt> => {
    const head = await attempt(url, "HEAD");
    if (head.err) return head;
    if (isRedirect(head.res)) return head;
    const ok = head.res.status >= 200 && head.res.status < 300;
    if (ok && !isHtmlish(head.res)) return head;
    let get = await attempt(url, "GET");
    if (!get.err && get.res.status >= 500) get = await attempt(url, "GET");
    if (get.err) return ok ? head : get;
    return get;
  };

  let current: URL;
  try {
    current = new URL(rawUrl);
  } catch {
    return failed("blocked", rawUrl);
  }
  current.username = "";
  current.password = "";
  visited.add(current.href);

  for (;;) {
    if (deps.signal?.aborted) return failed("timeout", current.href);
    if (!checkTarget(current, targetOptions).ok) return failed("blocked", current.href);

    const result = await probe(current);
    if (result.err) return failed(result.err.kind, current.href);
    const res = result.res;

    if (isRedirect(res)) {
      let next: URL;
      try {
        next = new URL(res.headers.location as string, current);
      } catch {
        return done({ finalStatus: res.status, headers: res.headers }, current.href);
      }
      next.username = "";
      next.password = "";
      if (!checkTarget(next, targetOptions).ok) return failed("blocked", current.href);
      if (visited.has(next.href) || hops.length >= deps.redirectLimit + 1) {
        return failed("too-many-redirects", current.href);
      }
      visited.add(next.href);
      hops.push(next.href);
      current = next;
      continue;
    }

    const ok = res.status >= 200 && res.status < 300;
    const landing = ok && res.body !== "" && isHtmlish(res) ? captureLanding(res.body) : undefined;
    return done(
      {
        finalStatus: res.status,
        headers: res.headers,
        ...(res.body !== "" ? { bodySnippet: res.body.slice(0, SNIPPET_CHARS) } : {}),
        ...(landing ? { landing } : {}),
      },
      current.href,
    );
  }
}
