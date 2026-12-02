import { readFileSync } from "node:fs";
import http from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { AnalysisSchema, BrandConfigSchema, type LinkResult } from "@yuniro/engine";
import { createOffChecker, createRecordedChecker, type LinkChecker } from "@yuniro/engine/network";
import { createApp, type App } from "./http.js";
import { createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

const root = new URL("../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const brand = BrandConfigSchema.parse(JSON.parse(read("config/brands/example-brand.json")));
const html = read("fixtures/emails/broken-sample.html");
const subject = read("fixtures/emails/broken-sample.subject.txt").trim();
const preheader = read("fixtures/emails/broken-sample.preheader.txt").trim();
const recorded = JSON.parse(read("fixtures/emails/broken-sample.links.json")) as LinkResult[];

const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

async function start(checker: LinkChecker = createRecordedChecker(recorded)) {
  const storage = createMemoryStorage({ ttlMs: 3_600_000 });
  const service = createAnalysisService({ storage, checker, brand });
  const app = createApp({ service, host: "127.0.0.1", port: 0 });
  apps.push(app);
  const { port } = await app.listen();
  const base = `http://127.0.0.1:${port}`;
  const json = (
    path: string,
    method: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    fetch(base + path, {
      method,
      headers: {
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
        ...headers,
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  return { base, port, service, json };
}

type Started = Awaited<ReturnType<typeof start>>;
const create = async (s: Started, body: unknown = { html, subject, preheader }) => {
  const r = await s.json("/api/analyses", "POST", body);
  return { status: r.status, body: (await r.json()) as { id: string } & Record<string, unknown> };
};

/** Wait for the analysis to finish by reading its event stream to the end. */
async function finish(s: Started, id: string): Promise<string> {
  const r = await fetch(`${s.base}/api/analyses/${id}/events`);
  return r.text();
}

const parseSse = (text: string) =>
  text
    .split("\n\n")
    .filter((b) => b.includes("event:"))
    .map((b) => {
      const f = (k: string) =>
        b
          .split("\n")
          .find((l) => l.startsWith(k + ":"))
          ?.slice(k.length + 1)
          .trim();
      return {
        id: Number(f("id")),
        event: f("event") as string,
        data: JSON.parse(f("data") as string),
      };
    });

/** A raw request, so a test can set the Host and Origin headers that fetch will not let it. */
function raw(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  body?: string,
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

describe("health and headers", () => {
  it("reports version, link-check mode and storage mode", async () => {
    const s = await start(createOffChecker());
    const r = await s.json("/api/health", "GET");
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({
      version: "0.1.0",
      linkCheckMode: "off",
      storageMode: "memory",
      aiDemo: false,
    });
  });

  it("sends no-store, nosniff and no-referrer on every response", async () => {
    const s = await start();
    for (const path of ["/api/health", "/api/analyses/" + "a".repeat(32), "/nope"]) {
      const r = await s.json(path, "GET");
      expect(r.headers.get("cache-control"), path).toContain("no-store");
      expect(r.headers.get("x-content-type-options"), path).toBe("nosniff");
      expect(r.headers.get("referrer-policy"), path).toBe("no-referrer");
    }
  });
});

describe("create and fetch", () => {
  it("creates an analysis (201), and the finished analysis validates against the schema", async () => {
    const s = await start();
    const { status, body } = await create(s);
    expect(status).toBe(201);
    expect(body.id).toMatch(/^[0-9a-f]{32}$/);
    await finish(s, body.id);
    const r = await s.json(`/api/analyses/${body.id}`, "GET");
    expect(r.status).toBe(200);
    const analysis = AnalysisSchema.parse(await r.json());
    expect(analysis.verdict.result).toBe("no-go");
    expect(analysis.stages.verdict.state).toBe("done");
    expect(analysis.input.html).toBe(html);
  });

  it("sets a Location header", async () => {
    const s = await start();
    const r = await s.json("/api/analyses", "POST", { html });
    const { id } = (await r.json()) as { id: string };
    expect(r.headers.get("location")).toBe(`/api/analyses/${id}`);
  });

  it("answers 400 invalid_input with the failing fields", async () => {
    const s = await start();
    for (const body of [
      {},
      { html: "" },
      { html: 5 },
      { html, subject: 3 },
      { html, profile: "x" },
    ]) {
      const r = await create(s, body);
      expect(r.status, JSON.stringify(body)).toBe(400);
      expect(r.body.error).toBe("invalid_input");
      expect(Array.isArray(r.body.fields)).toBe(true);
    }
    const bad = await s.json("/api/analyses", "POST", undefined);
    expect(bad.status).toBe(400);
  });

  it("answers 400 for malformed JSON and for a non-JSON content type", async () => {
    const s = await start();
    const malformed = await fetch(s.base + "/api/analyses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{not json",
    });
    expect(malformed.status).toBe(400);
    const plain = await fetch(s.base + "/api/analyses", {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ html }),
    });
    expect(plain.status).toBe(400);
    expect(((await plain.json()) as { fields: string[] }).fields).toContain("content-type");
  });

  it("answers 413 for HTML over 2 MB, with the limit", async () => {
    const s = await start();
    const big = "<p>" + "x".repeat(2 * 1024 * 1024) + "</p>";
    const r = await create(s, { html: big });
    expect(r.status).toBe(413);
    expect(r.body).toMatchObject({ error: "too_large", limitBytes: 2 * 1024 * 1024 });
  });

  it("refuses a huge body by its declared length without reading it", async () => {
    const s = await start();
    const r = await raw(s.port, "POST", "/api/analyses", {
      host: `127.0.0.1:${s.port}`,
      "content-type": "application/json",
      "content-length": String(50 * 1024 * 1024),
    });
    expect(r.status).toBe(413);
  });

  it("answers 404 for an unknown or malformed id and for unknown routes", async () => {
    const s = await start();
    for (const p of [
      "/api/analyses/" + "a".repeat(32),
      "/api/analyses/zzz",
      "/api/analyses/../x",
      "/api/nope",
    ]) {
      const r = await s.json(p, "GET");
      expect(r.status, p).toBe(404);
      expect(await r.json()).toEqual({ error: "not_found" });
    }
  });
});

describe("local-server safety", () => {
  it("refuses a request whose Host is not this machine (DNS rebinding)", async () => {
    const s = await start();
    const r = await raw(s.port, "GET", "/api/health", { host: "evil.example.com" });
    expect(r.status).toBe(403);
    expect(JSON.parse(r.text)).toEqual({ error: "forbidden" });
  });

  it("refuses a write whose Origin is another site (cross-site request)", async () => {
    const s = await start();
    const body = JSON.stringify({ html });
    const r = await raw(
      s.port,
      "POST",
      "/api/analyses",
      {
        host: `127.0.0.1:${s.port}`,
        origin: "https://evil.example.com",
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
      body,
    );
    expect(r.status).toBe(403);
    const same = await raw(
      s.port,
      "POST",
      "/api/analyses",
      {
        host: `127.0.0.1:${s.port}`,
        origin: `http://127.0.0.1:${s.port}`,
        "content-type": "application/json",
        "content-length": String(Buffer.byteLength(body)),
      },
      body,
    );
    expect(same.status).toBe(201);
  });

  it("accepts localhost and the loopback names as Host", async () => {
    const s = await start();
    for (const host of [`localhost:${s.port}`, `127.0.0.1:${s.port}`, `[::1]:${s.port}`]) {
      const r = await raw(s.port, "GET", "/api/health", { host });
      expect(r.status, host).toBe(200);
    }
  });
});

describe("event stream (SSE)", () => {
  it("replays the whole log with gapless ids, ends at complete, and uses the SSE format", async () => {
    const s = await start();
    const { body } = await create(s);
    const res = await fetch(`${s.base}/api/analyses/${body.id}/events`);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const events = parseSse(await res.text());
    expect(events.map((e) => e.id)).toEqual(events.map((_, i) => i + 1));
    expect(events[0]!.event).toBe("stage");
    expect(events.at(-1)!.event).toBe("complete");
    expect(events.some((e) => e.event === "findings")).toBe(true);
    expect(events.some((e) => e.event === "link")).toBe(true);
  });

  it("a reconnecting client sends Last-Event-ID and gets only what it missed", async () => {
    const s = await start();
    const { body } = await create(s);
    const all = parseSse(await finish(s, body.id));
    const cut = Math.floor(all.length / 2);
    const res = await fetch(`${s.base}/api/analyses/${body.id}/events`, {
      headers: { "last-event-id": String(all[cut - 1]!.id) },
    });
    const tail = parseSse(await res.text());
    expect(tail.map((e) => e.id)).toEqual(all.slice(cut).map((e) => e.id));
    expect(tail).toEqual(all.slice(cut));
  });

  it("a client past the end gets nothing and the stream closes", async () => {
    const s = await start();
    const { body } = await create(s);
    const all = parseSse(await finish(s, body.id));
    const res = await fetch(`${s.base}/api/analyses/${body.id}/events`, {
      headers: { "last-event-id": String(all.length) },
    });
    expect(parseSse(await res.text())).toEqual([]);
  });

  it("follows a run that is still in progress, and ends when it completes", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const slow: LinkChecker = {
      mode: "recorded",
      check: async (requests, opts) => {
        await gate;
        const out = recorded.filter((r) => requests.some((q) => q.url === r.url));
        for (const r of out) opts?.onResult?.(r);
        return out;
      },
    };
    const s = await start(slow);
    const { body } = await create(s);
    const res = await fetch(`${s.base}/api/analyses/${body.id}/events`);
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    // the static findings arrive while the links are still blocked
    while (!text.includes("event: findings")) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
    expect(text).toContain("event: findings");
    expect(text).not.toContain("event: complete");
    release();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
    }
    expect(text).toContain("event: complete");
    expect(text).toContain("event: link");
  });

  it("answers 404 for the stream of an unknown analysis", async () => {
    const s = await start();
    const r = await fetch(`${s.base}/api/analyses/${"a".repeat(32)}/events`);
    expect(r.status).toBe(404);
  });
});

describe("overrides, fixes and export", () => {
  it("records and clears an override, and the verdict follows (AC-7)", async () => {
    const s = await start(createOffChecker());
    const { body } = await create(s);
    await finish(s, body.id);
    const analysis = AnalysisSchema.parse(
      await (await s.json(`/api/analyses/${body.id}`, "GET")).json(),
    );
    const blockers = analysis.verdict.openBlockers;
    let last: { verdict: { result: string }; finding: { status: string } } | undefined;
    for (const b of blockers) {
      const r = await s.json(`/api/analyses/${body.id}/overrides/${encodeURIComponent(b)}`, "PUT", {
        note: "ok by owner",
      });
      expect(r.status).toBe(200);
      last = (await r.json()) as typeof last;
    }
    expect(last!.verdict.result).toBe("go");
    expect(last!.finding.status).toBe("overridden");
    const cleared = await s.json(
      `/api/analyses/${body.id}/overrides/${encodeURIComponent(blockers[0]!)}`,
      "DELETE",
    );
    expect(cleared.status).toBe(200);
    expect(((await cleared.json()) as { verdict: { result: string } }).verdict.result).toBe(
      "no-go",
    );
  });

  it("answers 400 for an empty note and 404 for an unknown finding", async () => {
    const s = await start(createOffChecker());
    const { body } = await create(s);
    await finish(s, body.id);
    const analysis = AnalysisSchema.parse(
      await (await s.json(`/api/analyses/${body.id}`, "GET")).json(),
    );
    const id = encodeURIComponent(analysis.verdict.openBlockers[0]!);
    expect(
      (await s.json(`/api/analyses/${body.id}/overrides/${id}`, "PUT", { note: " " })).status,
    ).toBe(400);
    expect((await s.json(`/api/analyses/${body.id}/overrides/${id}`, "PUT", {})).status).toBe(400);
    expect(
      (await s.json(`/api/analyses/${body.id}/overrides/nope`, "PUT", { note: "x" })).status,
    ).toBe(404);
  });

  it("lists patches, filters by state, applies, dismisses and reports conflicts", async () => {
    const s = await start();
    const { body } = await create(s);
    await finish(s, body.id);
    const base = `/api/analyses/${body.id}`;
    const list = (await (await s.json(`${base}/patches`, "GET")).json()) as Array<{
      id: string;
      state: string;
      preview: object;
    }>;
    expect(list.length).toBeGreaterThan(1);
    expect(list[0]!.preview).toBeDefined();
    expect((await s.json(`${base}/patches?state=bogus`, "GET")).status).toBe(400);
    const proposed = (await (
      await s.json(`${base}/patches?state=proposed`, "GET")
    ).json()) as typeof list;
    expect(proposed.length).toBe(list.length);

    const dismissed = await s.json(
      `${base}/patches/${encodeURIComponent(proposed[0]!.id)}/dismiss`,
      "POST",
    );
    expect(dismissed.status).toBe(200);
    expect(((await dismissed.json()) as { state: string }).state).toBe("dismissed");
    expect(
      (await s.json(`${base}/patches/${encodeURIComponent(proposed[0]!.id)}/dismiss`, "POST"))
        .status,
    ).toBe(409);
    expect((await s.json(`${base}/patches/nope/dismiss`, "POST")).status).toBe(404);

    const apply = await s.json(`${base}/patches/apply`, "POST", { patchIds: [proposed[1]!.id] });
    expect(apply.status).toBe(200);
    const out = (await apply.json()) as {
      applied: unknown[];
      currentHtml: string;
      verdict: unknown;
    };
    expect(out.applied.length).toBe(1);
    expect(out.currentHtml).not.toBe(html);
    const again = await s.json(`${base}/patches/apply`, "POST", { patchIds: [proposed[1]!.id] });
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe("patch_conflict");
    expect((await s.json(`${base}/patches/apply`, "POST", { patchIds: ["nope"] })).status).toBe(
      404,
    );
    expect((await s.json(`${base}/patches/apply`, "POST", { patchIds: [] })).status).toBe(400);
  });

  it("exports a self-contained report that escapes pasted content", async () => {
    const s = await start(createOffChecker());
    const { body } = await create(s);
    await finish(s, body.id);
    const analysis = AnalysisSchema.parse(
      await (await s.json(`/api/analyses/${body.id}`, "GET")).json(),
    );
    const f = encodeURIComponent(analysis.verdict.openBlockers[0]!);
    await s.json(`/api/analyses/${body.id}/overrides/${f}`, "PUT", {
      note: "<script>alert(1)</script><img src=x onerror=y>",
    });
    const r = await s.json(`/api/analyses/${body.id}/export.html`, "GET");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    expect(r.headers.get("content-security-policy")).toContain("default-src 'none'");
    const page = await r.text();
    expect(page).toContain("NO-GO");
    expect(page).toMatch(/blockers? must be fixed or marked OK|No blockers remain/);
    expect(page).toContain("Most important:");
    expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(page).not.toMatch(/<script|<img|onerror=y>/);
    expect(page).not.toMatch(/https?:\/\/(?!www\.w3\.org)[^\s"'<]*\.(js|css|png|woff2?)/);
  });
});

describe("raw data page", () => {
  it("serves a plain page and its script from this server, with a strict policy", async () => {
    const s = await start();
    const page = await s.json("/raw", "GET");
    expect(page.status).toBe(200);
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'");
    const text = await page.text();
    for (const id of [
      "health",
      "stages",
      "verdict",
      "findings",
      "links",
      "patches",
      "events",
      "analysis",
    ]) {
      expect(text, id).toContain(`id="${id}"`);
    }
    expect(text).toContain('src="/raw.js"');
    expect(text).not.toMatch(/https?:\/\//);
    const js = await s.json("/raw.js", "GET");
    expect(js.status).toBe(200);
    expect(js.headers.get("content-type")).toContain("javascript");
    expect(await js.text()).toContain("/api/analyses");
  });

  it("redirects / to the raw page until the polished UI exists", async () => {
    const s = await start();
    const r = await fetch(s.base + "/", { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/raw");
  });
});
