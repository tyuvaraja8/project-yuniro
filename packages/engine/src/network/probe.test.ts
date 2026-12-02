import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { probeHostedModels } from "./hosted.js";

/** The probe times each model on a trivial prompt (no email content). A local fake answers. */

const KEY = "sk-test-NEVER-REAL-0123456789";
let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

type Reply = { status: number; body?: string; delayMs?: number; hang?: boolean };
async function start(byModel: Record<string, Reply>) {
  const seen: Array<Record<string, unknown>> = [];
  let auth: string | undefined;
  server = createServer((req, res) => {
    auth = req.headers.authorization;
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const body = JSON.parse(data) as { model: string };
      seen.push(body);
      const r = byModel[body.model] ?? { status: 500 };
      if (r.hang) return;
      setTimeout(() => {
        res.writeHead(r.status, { "content-type": "application/json" });
        res.end(r.body ?? "{}");
      }, r.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  return {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`,
    seen,
    auth: () => auth,
  };
}
const ok = (content: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({
    choices: [{ finish_reason: "stop", message: { content, ...extra } }],
    usage: { completion_tokens: 7 },
  });

describe("probeHostedModels", () => {
  it("times every model in order, with the outcome of each", async () => {
    const { baseUrl } = await start({
      "a/fast:free": { status: 200, body: ok("OK") },
      "a/slow:free": { status: 200, body: ok("OK"), delayMs: 150 },
      "a/down:free": { status: 503 },
      "a/hung:free": { status: 200, hang: true },
      "a/empty:free": { status: 200, body: ok("", { reasoning: "thinking..." }) },
    });
    const out = await probeHostedModels({
      baseUrl,
      apiKey: KEY,
      timeoutMs: 400,
      models: ["a/fast:free", "a/slow:free", "a/down:free", "a/hung:free", "a/empty:free"],
    });
    expect(out.map((r) => [r.model, r.ok, r.reason])).toEqual([
      ["a/fast:free", true, undefined],
      ["a/slow:free", true, undefined],
      ["a/down:free", false, "status"],
      ["a/hung:free", false, "timeout"],
      ["a/empty:free", false, "bad-reply"],
    ]);
    expect(out[0]).toMatchObject({ finish: "stop", tokens: 7, preview: "OK" });
    expect(out[1]!.ms).toBeGreaterThanOrEqual(120);
    expect(out[2]!.status).toBe(503);
    expect(out[3]!.ms).toBeGreaterThanOrEqual(350);
    expect(out[4]!.thought).toBe(true); // it sent thinking but no answer
  });

  it("sends only a trivial prompt, with the same low-effort settings as the demo, and the key only in the header", async () => {
    const { baseUrl, seen, auth } = await start({ "a/m:free": { status: 200, body: ok("OK") } });
    const out = await probeHostedModels({ baseUrl, apiKey: KEY, models: ["a/m:free"] });
    expect(auth()).toBe(`Bearer ${KEY}`);
    const sent = JSON.stringify(seen[0]);
    expect(sent).not.toContain(KEY);
    expect(sent).toMatch(/OK/);
    expect(sent.length).toBeLessThan(600); // nothing but the trivial prompt
    expect(seen[0]).toMatchObject({
      max_tokens: 2048,
      reasoning: { effort: "low", exclude: true },
    });
    expect(JSON.stringify(out)).not.toContain(KEY);
  });

  it("refuses a missing key", async () => {
    await expect(
      probeHostedModels({ baseUrl: "http://127.0.0.1:9/v1", apiKey: "", models: ["a/m:free"] }),
    ).rejects.toThrow(/key/i);
  });

  it("reports no connection when nothing is listening", async () => {
    const out = await probeHostedModels({
      baseUrl: "http://127.0.0.1:9/v1",
      apiKey: KEY,
      models: ["a/m:free"],
      timeoutMs: 2000,
    });
    expect(out[0]).toMatchObject({ ok: false, reason: "no-connection" });
  });
});
