import { readFileSync } from "node:fs";
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { BrandConfigSchema } from "@yuniro/engine";
import { createOffChecker } from "@yuniro/engine/network";
import { createApp, type App } from "./http.js";
import { createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

async function serve() {
  const logs: Record<string, unknown>[] = [];
  const service = createAnalysisService({
    storage: createMemoryStorage({ ttlMs: 60_000 }),
    checker: createOffChecker(),
    brand: BrandConfigSchema.parse({ brand: "t" }),
  });
  const app = createApp({ service, host: "127.0.0.1", port: 0, log: (e) => logs.push(e) });
  apps.push(app);
  const { port } = await app.listen();
  const get = (path: string) =>
    new Promise<number>((resolve, reject) => {
      http
        .get({ host: "127.0.0.1", port, path }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        })
        .on("error", reject);
    });
  return { get, logs, base: `http://127.0.0.1:${port}` };
}

const requests = (logs: Record<string, unknown>[]) => logs.filter((l) => l.event === "request");
const ID = "a".repeat(32);

describe("the browser's tab icon", () => {
  it("is answered with no content instead of a 404, and the page carries its own inline icon", async () => {
    const s = await serve();
    expect(await s.get("/favicon.ico")).toBe(204);
    expect(requests(s.logs).some((l) => l.status === 404)).toBe(false);
    const page = readFileSync(new URL("../../web/index.html", import.meta.url), "utf8");
    expect(page).toMatch(/<link[^>]*rel="icon"[^>]*href="data:image\/svg\+xml,/);
  });
});

describe("log lines for failed requests say which request failed", () => {
  it("names the route, with ids replaced, and the reason, for a stale analysis address", async () => {
    const s = await serve();
    expect(await s.get(`/api/analyses/${ID}/events`)).toBe(404);
    expect(await s.get(`/api/analyses/${ID}`)).toBe(404);
    const failed = requests(s.logs).filter((l) => l.status === 404);
    expect(failed.map((l) => l.route)).toEqual([
      "GET /api/analyses/:id/events",
      "GET /api/analyses/:id",
    ]);
    for (const l of failed) expect(l.reason).toBe("not_found");
  });

  it("names an unknown path, and a request for a foreign Host", async () => {
    const s = await serve();
    expect(await s.get("/nope/nothing")).toBe(404);
    const bad = await new Promise<number>((resolve, reject) => {
      http
        .get(s.base + "/api/health", { headers: { host: "evil.example.com" } }, (res) => {
          res.resume();
          res.on("end", () => resolve(res.statusCode ?? 0));
        })
        .on("error", reject);
    });
    expect(bad).toBe(403);
    const lines = requests(s.logs);
    expect(lines.find((l) => l.status === 404)).toMatchObject({
      route: "GET /nope/nothing",
      reason: "not_found",
    });
    expect(lines.find((l) => l.status === 403)).toMatchObject({ reason: "forbidden" });
  });

  it("never logs a query string, control characters, or more than a short path", async () => {
    const s = await serve();
    await s.get("/x?html=%3Cp%3Esecret-subscriber%3C/p%3E&token=abc");
    await s.get("/" + "long".repeat(100));
    await s.get("/a%0d%0aSet-Cookie:x");
    const text = JSON.stringify(s.logs);
    expect(text).not.toContain("secret-subscriber");
    expect(text).not.toContain("token=abc");
    for (const l of requests(s.logs)) {
      const route = String(l.route ?? "");
      expect(route.length).toBeLessThanOrEqual(90);
      expect([...route].some((ch) => ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127)).toBe(
        false,
      );
    }
  });

  it("keeps the success lines as they were", async () => {
    const s = await serve();
    await s.get("/api/health");
    expect(requests(s.logs)[0]).toMatchObject({ route: "GET /api/health", status: 200 });
    expect(requests(s.logs)[0]).not.toHaveProperty("reason");
  });
});
