import http from "node:http";
import type { AddressInfo } from "node:net";
import type { AddressPolicy } from "./ssrf.js";

/**
 * A scripted local HTTP server for the link-checker tests (never used in production code). It
 * records every request it receives, so tests can prove what was and was not sent.
 */

export interface SeenRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
}

export interface TestServer {
  port: number;
  origin: string;
  hits: SeenRequest[];
  maxConcurrent: number;
  close(): Promise<void>;
}

export type Handler = (
  req: http.IncomingMessage,
  res: http.ServerResponse,
  hits: SeenRequest[],
) => void;

export async function startTestServer(handler: Handler): Promise<TestServer> {
  const hits: SeenRequest[] = [];
  let active = 0;
  const state = { maxConcurrent: 0 };
  const server = http.createServer((req, res) => {
    hits.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers });
    active += 1;
    state.maxConcurrent = Math.max(state.maxConcurrent, active);
    res.on("close", () => {
      active -= 1;
    });
    handler(req, res, hits);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    hits,
    get maxConcurrent() {
      return state.maxConcurrent;
    },
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

/** Allows the literal loopback address only: names such as `localhost` stay refused. */
export const loopbackLiteralOnly: AddressPolicy = (ip, host) =>
  ip === "127.0.0.1" && host === "127.0.0.1";

export const html = (title: string, words = 60): string =>
  `<html><head><title>${title}</title></head><body><h1>${title}</h1><p>${Array.from({ length: words }, (_, i) => `word${i}`).join(" ")}</p></body></html>`;
