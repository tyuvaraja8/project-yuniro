import http from "node:http";
import type { Analysis, Finding } from "@yuniro/engine";
import type { OpenStream, PatchView, StreamMessage } from "./api.js";

/**
 * Test helpers. The UI tests run in a DOM environment whose own fetch is cross-origin, so they talk
 * to the real server through node:http instead; these adapters have the same shape as the browser's.
 */

export function nodeFetchFor(port: number): typeof fetch {
  return ((path: string, init: RequestInit = {}) =>
    new Promise((resolve, reject) => {
      const headers = (init.headers ?? {}) as Record<string, string>;
      const body = typeof init.body === "string" ? init.body : undefined;
      const req = http.request(
        {
          host: "127.0.0.1",
          port,
          path,
          method: init.method ?? "GET",
          headers: {
            ...headers,
            ...(body ? { "content-length": String(Buffer.byteLength(body)) } : {}),
          },
        },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (text += c));
          res.on("end", () => {
            const status = res.statusCode ?? 0;
            resolve({
              ok: status >= 200 && status < 300,
              status,
              headers: new Headers(res.headers as Record<string, string>),
              json: async () => JSON.parse(text) as unknown,
              text: async () => text,
            } as Response);
          });
        },
      );
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    })) as typeof fetch;
}

/** A stand-in for EventSource: reads the real event stream over node:http. */
export function nodeStreamFor(port: number, closed?: string[]): OpenStream {
  return (url, onMessage, onError) => {
    let done = false;
    const req = http.get({ host: "127.0.0.1", port, path: url }, (res) => {
      let buffer = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buffer += chunk;
        let at: number;
        while ((at = buffer.indexOf("\n\n")) >= 0) {
          const block = buffer.slice(0, at);
          buffer = buffer.slice(at + 2);
          const field = (k: string): string | undefined =>
            block
              .split("\n")
              .find((l) => l.startsWith(`${k}:`))
              ?.slice(k.length + 1)
              .trim();
          const type = field("event");
          if (!type || done) continue;
          const data = ((): unknown => {
            try {
              return JSON.parse(field("data") ?? "null");
            } catch {
              return null;
            }
          })();
          const message: StreamMessage = { id: Number(field("id")) || 0, type, data };
          onMessage(message);
        }
      });
      res.on("close", () => {
        if (!done) onError();
      });
    });
    req.on("error", () => {
      if (!done) onError();
    });
    return () => {
      done = true;
      closed?.push(url);
      req.destroy();
    };
  };
}

export const waitFor = async <T>(
  probe: () => T | undefined | null | false,
  what = "condition",
  ms = 4000,
): Promise<T> => {
  const end = Date.now() + ms;
  for (;;) {
    const value = probe();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
};

export const flush = (ms = 30): Promise<void> => new Promise((r) => setTimeout(r, ms));

const stage = (state: Analysis["stages"]["parse"]["state"]) => ({ state });

/** A hand-built analysis for component tests. */
export function makeAnalysis(over: Partial<Analysis> = {}): Analysis {
  return {
    id: "a".repeat(32),
    createdAt: "2026-12-01T00:00:00.000Z",
    input: { html: "<p>Hello</p>", profile: "sfmc", llmEnabled: false },
    stages: {
      parse: stage("done"),
      static: stage("done"),
      links: stage("skipped"),
      llm: stage("skipped"),
      verdict: stage("done"),
    },
    findings: [],
    links: [],
    patches: [],
    overrides: [],
    verdict: { result: "go", openBlockers: [], byCategory: {} },
    ranking: [],
    summary: { headline: "", points: [], notes: [] },
    explanations: [],
    guided: [],
    inputChanges: [],
    appliedOrder: [],
    currentHtml: "<p>Hello</p>",
    ...over,
  };
}

export const makeFinding = (id: string, extra: Partial<Finding> = {}): Finding => ({
  id,
  ruleId: "LINK-003",
  category: "link",
  severity: "blocker",
  source: "rule",
  span: { start: 0, end: 3 },
  message: `Problem ${id}`,
  patchIds: [],
  status: "open",
  ...extra,
});

export const makePatch = (
  id: string,
  findingId: string,
  extra: Partial<PatchView> = {},
): PatchView => ({
  id,
  findingId,
  start: 0,
  end: 3,
  expected: "<p>",
  replacement: "<div>",
  reason: `Change ${id}`,
  risk: "low",
  origin: "rule",
  state: "proposed",
  preview: { before: "<p>", after: "<div>" },
  ...extra,
});
