import http from "node:http";
import type { AddressInfo } from "node:net";
import {
  ApplyPatchesRequestSchema,
  CreateAnalysisRequestSchema,
  MAX_HTML_BYTES,
  OverrideRequestSchema,
  PatchStatusSchema,
  type ApiError,
} from "@yuniro/engine";
import { RAW_HTML, RAW_JS } from "./raw.js";
import { ServiceError, type AnalysisService } from "./service.js";
import type { StaticFile, StaticSource } from "./static.js";
import { ID_PATTERN } from "./storage/types.js";

/**
 * The thin HTTP layer: node:http only, no framework. It owns routing, body limits, the error
 * contract and the local-server safety checks; every decision about an analysis is the service's.
 */

/**
 * Raw request-body cap. JSON can grow HTML up to six times (a control character becomes \u00XX),
 * so 2 MB of legitimate HTML always fits; the exact 2 MB limit on the HTML itself is checked after
 * parsing and answered with 413 too. A declared length above the cap is refused without reading.
 */
export const MAX_BODY_BYTES = MAX_HTML_BYTES * 6;

export interface AppOptions {
  service: AnalysisService;
  host: string;
  port: number;
  /** The built web app, by exact file name (see static.ts). Without it, / shows the raw page. */
  staticFiles?: StaticSource;
  /** Tests lower this to prove the cap; the product uses MAX_BODY_BYTES. */
  maxBodyBytes?: number;
  /** Structured log lines: route, status and duration only, never content. */
  log?: (entry: Record<string, unknown>) => void;
}

export interface App {
  server: http.Server;
  listen(): Promise<{ port: number }>;
  close(): Promise<void>;
}

const SECURITY_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Cross-Origin-Resource-Policy": "same-origin",
};

const RAW_CSP =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// The app loads nothing but its own script and style, and only data: images. The email preview
// is a sandboxed srcdoc frame that inherits this policy, so it can never fetch a remote image.
const APP_CSP =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; connect-src 'self'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const EXPORT_CSP = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** A short, safe description of a request for the log: method and path, never the query. */
function describeRequest(req: http.IncomingMessage): string {
  let path = "(unreadable)";
  try {
    path = new URL(req.url ?? "/", "http://local").pathname;
    path = decodeURIComponent(path);
  } catch {
    /* keep what we have */
  }
  const printable = [...path]
    .map((ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? "?" : ch))
    .join("");
  const cleaned = printable.replace(/[0-9a-f]{32}/g, ":id");
  const short = cleaned.length > 80 ? `${cleaned.slice(0, 80)}…` : cleaned;
  return `${(req.method ?? "GET").toUpperCase().slice(0, 10)} ${short}`;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError | { error: string },
  ) {
    super(String((body as { error: string }).error));
  }
}

/** The Host names this server answers to: loopback, plus the configured host unless it is a wildcard. */
export function allowedHostsFor(configuredHost: string): Set<string> {
  const names = new Set(LOOPBACK_HOSTS);
  const h = hostname(configuredHost);
  if (h !== "" && h !== "0.0.0.0" && h !== "[::]" && h !== "::" && h !== "[::0]") names.add(h);
  return names;
}

const hostname = (hostHeader: string): string => {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith("[")) return h.slice(0, h.indexOf("]") + 1);
  return h.split(":")[0] ?? "";
};

function send(
  res: http.ServerResponse,
  status: number,
  body: unknown,
  extra: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    ...extra,
  });
  res.end(text);
}

function sendText(
  res: http.ServerResponse,
  status: number,
  type: string,
  text: string,
  extra: Record<string, string> = {},
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": type,
    "Content-Length": Buffer.byteLength(text),
    ...extra,
  });
  res.end(text);
}

function sendBuffer(
  res: http.ServerResponse,
  status: number,
  file: StaticFile,
  extra: Record<string, string> = {},
  headOnly = false,
): void {
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    "Content-Type": file.type,
    "Content-Length": file.body.length,
    ...extra,
  });
  res.end(headOnly ? undefined : file.body);
}

/** Read the body, refusing early when it is too big (by its declared length or as it arrives). */
function readBody(req: http.IncomingMessage, cap: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? 0);
    const tooLarge = (): HttpError =>
      new HttpError(413, { error: "too_large", limitBytes: MAX_HTML_BYTES });
    if (declared > cap) return reject(tooLarge());
    const chunks: Buffer[] = [];
    let bytes = 0;
    req.on("data", (c: Buffer) => {
      bytes += c.length;
      if (bytes > cap) {
        chunks.length = 0;
        req.pause();
        reject(tooLarge());
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

const invalid = (fields: string[]): HttpError =>
  new HttpError(400, { error: "invalid_input", fields });

async function readJson(req: http.IncomingMessage, cap: number): Promise<unknown> {
  const type = (req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase();
  if (type !== "application/json") throw invalid(["content-type"]);
  const text = await readBody(req, cap);
  try {
    return JSON.parse(text);
  } catch {
    throw invalid(["body"]);
  }
}

const fieldsOf = (issues: ReadonlyArray<{ path: PropertyKey[] }>): string[] => [
  ...new Set(issues.map((i) => (i.path.length ? i.path.map(String).join(".") : "body"))),
];

function decode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    throw new HttpError(404, { error: "not_found" });
  }
}

export function createApp(options: AppOptions): App {
  const { service } = options;
  const log = options.log ?? ((): void => undefined);
  const staticFiles = options.staticFiles;
  const allowedHosts = allowedHostsFor(options.host);
  const maxBody = options.maxBodyBytes ?? MAX_BODY_BYTES;

  async function streamEvents(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    id: string,
    after: number,
  ): Promise<void> {
    await service.events(id, after); // 404 before any header is sent
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.write("retry: 1000\n\n");

    let closed = false;
    let ticks = 0;
    let wake: (() => void) | undefined;
    const poke = (): void => {
      ticks += 1;
      const w = wake;
      wake = undefined;
      w?.();
    };
    res.on("close", () => {
      closed = true;
      poke();
    });
    const unsubscribe = service.subscribe(id, poke);
    const ping = setInterval(() => {
      if (!closed) res.write(": ping\n\n");
    }, 15_000);

    // a slow reader makes write() wait for "drain"; a disconnect must end that wait too
    const write = async (chunk: string): Promise<void> => {
      if (closed) return;
      if (res.write(chunk)) return;
      await new Promise<void>((r) => {
        const done = (): void => {
          res.off("drain", done);
          res.off("close", done);
          r();
        };
        res.once("drain", done);
        res.once("close", done);
      });
    };

    let cursor = after;
    try {
      let complete = false;
      while (!closed && !complete) {
        const seen = ticks;
        const batch = await service.events(id, cursor);
        for (const { seq, event } of batch) {
          await write(`id: ${seq}\nevent: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`);
          cursor = seq;
          if (event.type === "complete") complete = true;
        }
        if (complete) break;
        if (batch.length === 0 && !service.isRunning(id)) {
          // The run may have appended "complete" between our read and this check: read once more.
          if ((await service.events(id, cursor)).length === 0) break;
          continue;
        }
        if (ticks !== seen) continue; // something arrived while we were reading
        await new Promise<void>((r) => {
          wake = r;
        });
      }
    } finally {
      clearInterval(ping);
      unsubscribe();
      res.end();
    }
  }

  async function route(req: http.IncomingMessage, res: http.ServerResponse): Promise<string> {
    // local-server safety: only this machine's names, and no cross-site writes
    if (!allowedHosts.has(hostname(req.headers.host ?? ""))) {
      throw new HttpError(403, { error: "forbidden" });
    }
    const method = req.method ?? "GET";
    const origin = req.headers.origin;
    if (method !== "GET" && method !== "HEAD" && origin !== undefined) {
      let originHost = "";
      try {
        originHost = new URL(origin).host.toLowerCase();
      } catch {
        /* an unparseable origin is refused below */
      }
      if (originHost !== (req.headers.host ?? "").toLowerCase()) {
        throw new HttpError(403, { error: "forbidden" });
      }
    }

    let url: URL;
    try {
      url = new URL(req.url ?? "/", "http://local");
    } catch {
      throw invalid(["url"]);
    }
    if (url.host !== "local") throw invalid(["url"]); // "//host/path" style targets
    const parts = url.pathname.split("/").filter((p) => p !== "");

    const read = method === "GET" || method === "HEAD";
    if (read && parts.length === 1 && parts[0] === "favicon.ico") {
      // browsers always ask for this; the page carries its own icon, so there is nothing to send
      res.writeHead(204, SECURITY_HEADERS);
      res.end();
      return "GET /favicon.ico";
    }
    if (read && parts.length === 0) {
      const index = await staticFiles?.get("index.html");
      if (index) {
        sendBuffer(res, 200, index, { "Content-Security-Policy": APP_CSP }, method === "HEAD");
        return "GET /";
      }
      res.writeHead(302, { ...SECURITY_HEADERS, Location: "/raw" });
      res.end();
      return "GET /";
    }
    if (read && parts[0] !== "api" && parts[0] !== "raw" && parts[0] !== "raw.js") {
      // exact file names only; the path is never joined onto a folder
      const key = parts.join("/");
      const file = url.pathname === `/${key}` ? await staticFiles?.get(key) : undefined;
      if (file) {
        sendBuffer(
          res,
          200,
          file,
          file.type.startsWith("text/html") ? { "Content-Security-Policy": APP_CSP } : {},
          method === "HEAD",
        );
        return "GET /static";
      }
    }
    if (method === "GET" && parts.length === 1 && parts[0] === "raw") {
      sendText(res, 200, "text/html; charset=utf-8", RAW_HTML, {
        "Content-Security-Policy": RAW_CSP,
      });
      return "GET /raw";
    }
    if (method === "GET" && parts.length === 1 && parts[0] === "raw.js") {
      sendText(res, 200, "text/javascript; charset=utf-8", RAW_JS);
      return "GET /raw.js";
    }

    if (parts[0] !== "api") throw new HttpError(404, { error: "not_found" });

    if (method === "GET" && parts.length === 2 && parts[1] === "health") {
      send(res, 200, service.health());
      return "GET /api/health";
    }

    if (method === "GET" && parts.length === 2 && parts[1] === "brands") {
      send(res, 200, service.listBrands());
      return "GET /api/brands";
    }

    if (method === "GET" && parts.length === 2 && parts[1] === "profiles") {
      send(res, 200, service.listProfiles());
      return "GET /api/profiles";
    }

    if (method === "GET" && parts.length === 2 && parts[1] === "demo-samples") {
      send(res, 200, service.listDemoSamples());
      return "GET /api/demo-samples";
    }

    if (parts[1] !== "analyses") throw new HttpError(404, { error: "not_found" });

    if (method === "POST" && parts.length === 2) {
      const raw = await readJson(req, maxBody);
      const html = (raw as { html?: unknown } | null)?.html;
      if (typeof html === "string" && Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
        throw new HttpError(413, { error: "too_large", limitBytes: MAX_HTML_BYTES });
      }
      const parsed = CreateAnalysisRequestSchema.safeParse(raw);
      if (!parsed.success) throw invalid(fieldsOf(parsed.error.issues));
      const { id } = await service.create(parsed.data);
      send(res, 201, { id }, { Location: `/api/analyses/${id}` });
      return "POST /api/analyses";
    }

    const id = parts[2];
    if (id === undefined || !ID_PATTERN.test(id)) throw new HttpError(404, { error: "not_found" });
    const rest = parts.slice(3);

    if (method === "GET" && rest.length === 0) {
      send(res, 200, await service.get(id));
      return "GET /api/analyses/:id";
    }
    if (method === "GET" && rest.length === 1 && rest[0] === "events") {
      const header = req.headers["last-event-id"];
      const fromQuery = url.searchParams.get("lastEventId");
      const last = Number(Array.isArray(header) ? header[0] : (header ?? fromQuery ?? 0));
      await streamEvents(req, res, id, Number.isInteger(last) && last > 0 ? last : 0);
      return "GET /api/analyses/:id/events";
    }
    if (method === "GET" && rest.length === 1 && rest[0] === "export.html") {
      sendText(res, 200, "text/html; charset=utf-8", await service.exportHtml(id), {
        "Content-Security-Policy": EXPORT_CSP,
        "Content-Disposition": 'inline; filename="email-preflight-report.html"',
      });
      return "GET /api/analyses/:id/export.html";
    }
    if (
      method === "POST" &&
      rest[0] === "findings" &&
      rest.length === 3 &&
      rest[2] === "guided-fix"
    ) {
      const value = ((await readJson(req, maxBody)) as { value?: unknown } | null)?.value;
      if (typeof value !== "string") throw invalid(["value"]);
      send(res, 201, await service.proposeGuidedFix(id, decode(rest[1] as string), value));
      return "POST /api/analyses/:id/findings/:findingId/guided-fix";
    }
    if (method === "POST" && rest.length === 1 && rest[0] === "auto-fixes") {
      send(res, 200, await service.autoFixes(id));
      return "POST /api/analyses/:id/auto-fixes";
    }
    if (
      method === "PUT" &&
      rest.length === 1 &&
      (rest[0] === "subject" || rest[0] === "preheader")
    ) {
      const value = ((await readJson(req, maxBody)) as { value?: unknown } | null)?.value;
      if (typeof value !== "string") throw invalid(["value"]);
      send(
        res,
        200,
        rest[0] === "subject"
          ? await service.changeSubject(id, value)
          : await service.changePreheader(id, value),
      );
      return `PUT /api/analyses/:id/${rest[0]}`;
    }
    if (rest[0] === "overrides" && rest.length === 2) {
      const findingId = decode(rest[1] as string);
      if (method === "PUT") {
        const parsed = OverrideRequestSchema.safeParse(await readJson(req, maxBody));
        if (!parsed.success) throw invalid(fieldsOf(parsed.error.issues));
        send(res, 200, await service.setOverride(id, findingId, parsed.data.note));
        return "PUT /api/analyses/:id/overrides/:findingId";
      }
      if (method === "DELETE") {
        send(res, 200, await service.clearOverride(id, findingId));
        return "DELETE /api/analyses/:id/overrides/:findingId";
      }
    }
    if (rest[0] === "patches") {
      if (method === "GET" && rest.length === 1) {
        const stateParam = url.searchParams.get("state");
        const state = stateParam === null ? undefined : PatchStatusSchema.safeParse(stateParam);
        if (state && !state.success) throw invalid(["state"]);
        send(res, 200, await service.listPatches(id, state?.data));
        return "GET /api/analyses/:id/patches";
      }
      if (method === "POST" && rest.length === 2 && rest[1] === "apply") {
        const parsed = ApplyPatchesRequestSchema.safeParse(await readJson(req, maxBody));
        if (!parsed.success) throw invalid(fieldsOf(parsed.error.issues));
        send(res, 200, await service.applyPatches(id, parsed.data.patchIds));
        return "POST /api/analyses/:id/patches/apply";
      }
      if (method === "POST" && rest.length === 3 && rest[2] === "dismiss") {
        send(res, 200, await service.dismissPatch(id, decode(rest[1] as string)));
        return "POST /api/analyses/:id/patches/:patchId/dismiss";
      }
    }
    throw new HttpError(404, { error: "not_found" });
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    route(req, res)
      .then((name) =>
        log({ event: "request", route: name, status: res.statusCode, ms: Date.now() - started }),
      )
      .catch((err: unknown) => {
        if (res.headersSent) {
          res.end();
          return;
        }
        let status = 500;
        let body: unknown = { error: "internal_error" };
        if (err instanceof ServiceError || err instanceof HttpError) {
          status = err.status;
          body = err.body;
        } else {
          // the error kind only: a message can quote the request (and so the email)
          log({ event: "request_error", kind: err instanceof Error ? err.name : "unknown" });
        }
        const closeAfter: Record<string, string> = status === 413 ? { Connection: "close" } : {};
        // stop reading an oversized body once the answer is out
        if (status === 413) res.once("finish", () => req.destroy());
        send(res, status, body, closeAfter);
        log({
          event: "request",
          route: describeRequest(req),
          status,
          reason: (body as { error?: string }).error ?? "internal_error",
          ms: Date.now() - started,
        });
      });
  });

  // explicit limits, not the defaults of whichever Node version runs this
  server.requestTimeout = 30_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  return {
    server,
    listen: () =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(options.port, options.host, () => {
          resolve({ port: (server.address() as AddressInfo).port });
        });
      }),
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
