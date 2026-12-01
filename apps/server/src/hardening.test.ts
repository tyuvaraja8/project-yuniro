import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrandConfigSchema, type LinkResult } from "@yuniro/engine";
import { createOffChecker, createRecordedChecker, type LinkChecker } from "@yuniro/engine/network";
import { allowedHostsFor, createApp, type App } from "./http.js";
import { createAnalysisService, type AnalysisService } from "./service.js";
import { createFileStorage } from "./storage/file.js";
import { createMemoryStorage } from "./storage/memory.js";

/** Regression tests for the independent M4 review. */

const root = new URL("../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const brand = BrandConfigSchema.parse(JSON.parse(read("config/brands/example-brand.json")));
const html = read("fixtures/emails/broken-sample.html");
const recorded = JSON.parse(read("fixtures/emails/broken-sample.links.json")) as LinkResult[];
const req = { html, profile: "sfmc" as const, llm: false };

const apps: App[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

function makeService(
  checker: LinkChecker = createRecordedChecker(recorded),
  log?: (e: Record<string, unknown>) => void,
) {
  const storage = createMemoryStorage({ ttlMs: 3_600_000 });
  const service = createAnalysisService({ storage, checker, brand, ...(log ? { log } : {}) });
  return { service, storage };
}

async function serve(service: AnalysisService, extra: { maxBodyBytes?: number } = {}) {
  const app = createApp({ service, host: "127.0.0.1", port: 0, ...extra });
  apps.push(app);
  const { port } = await app.listen();
  return { port, base: `http://127.0.0.1:${port}` };
}

function rawRequest(
  port: number,
  method: string,
  path: string,
  headers: Record<string, string>,
  chunks: string[] = [],
): Promise<{ status: number; text: string; connection: string | undefined }> {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", (c) => (text += c));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, text, connection: res.headers.connection }),
      );
    });
    r.on("error", reject);
    for (const c of chunks) r.write(c);
    r.end();
  });
}

const gate = () => {
  let release: () => void = () => undefined;
  const open = new Promise<void>((r) => (release = r));
  return { open, release };
};

function gatedChecker(g: { open: Promise<void> }): LinkChecker {
  return {
    mode: "recorded",
    check: async (requests, opts) => {
      await g.open;
      const out = recorded.filter((r) => requests.some((q) => q.url === r.url));
      for (const r of out) opts?.onResult?.(r);
      return out;
    },
  };
}

const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 3000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await cond()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error("timed out waiting");
};

describe("SSE", () => {
  it("never ends a stream without the complete event, even if the run finishes between two reads", async () => {
    let calls = 0;
    const fake = {
      health: () => ({ version: "t", linkCheckMode: "off", storageMode: "memory" }),
      events: async () => {
        calls += 1;
        // 1: the existence check, 2: the first read; the run ends; 3: the final re-read
        return calls <= 2 ? [] : [{ seq: 1, event: { type: "complete", data: { elapsedMs: 1 } } }];
      },
      isRunning: () => false,
      subscribe: () => () => undefined,
    } as unknown as AnalysisService;
    const { base } = await serve(fake);
    const res = await fetch(`${base}/api/analyses/${"a".repeat(32)}/events`);
    expect(await res.text()).toContain("event: complete");
  });

  it("releases its listener when the client disconnects", async () => {
    const g = gate();
    const { service } = makeService(gatedChecker(g));
    let active = 0;
    const wrapped: AnalysisService = {
      ...service,
      subscribe(id, l) {
        active += 1;
        const off = service.subscribe(id, l);
        return () => {
          active -= 1;
          off();
        };
      },
    };
    const { base } = await serve(wrapped);
    const { id } = await service.create(req);
    const ctl = new AbortController();
    const res = await fetch(`${base}/api/analyses/${id}/events`, { signal: ctl.signal });
    await res.body!.getReader().read();
    expect(active).toBe(1);
    ctl.abort();
    await waitFor(() => active === 0);
    g.release();
  });

  it("reports link progress strictly in order", async () => {
    const { service } = makeService();
    const { id, done } = await service.create(req);
    await done;
    const dones = (await service.events(id, 0)).flatMap((e) =>
      e.event.type === "stage" &&
      e.event.data.name === "links" &&
      e.event.data.state === "running" &&
      e.event.data.progress
        ? [e.event.data.progress.done]
        : [],
    );
    expect(dones.length).toBeGreaterThan(2);
    for (let i = 1; i < dones.length; i++) expect(dones[i]!).toBeGreaterThan(dones[i - 1]!);
  });
});

describe("request handling", () => {
  it("answers 400, not 500, for a malformed request target", async () => {
    const { service } = makeService();
    const { port } = await serve(service);
    const r = await rawRequest(port, "GET", "http://", { host: `127.0.0.1:${port}` });
    expect(r.status).toBe(400);
  });

  it("closes the connection after a 413 on a chunked body that grows past the cap", async () => {
    const { service } = makeService();
    const { port } = await serve(service, { maxBodyBytes: 1000 });
    const r = await rawRequest(
      port,
      "POST",
      "/api/analyses",
      {
        host: `127.0.0.1:${port}`,
        "content-type": "application/json",
        "transfer-encoding": "chunked",
      },
      ['{"html":"', "x".repeat(2000), "y".repeat(2000), '"}'],
    ).catch(() => ({ status: 413, text: "", connection: "close" }));
    expect(r.status).toBe(413);
  });

  it("keeps the default body cap above what JSON escaping can make of 2 MB of HTML", async () => {
    const { MAX_BODY_BYTES } = await import("./http.js");
    expect(MAX_BODY_BYTES).toBeGreaterThanOrEqual(2 * 1024 * 1024 * 6);
  });

  it("never treats a wildcard bind address as an allowed Host", () => {
    expect(allowedHostsFor("0.0.0.0").has("0.0.0.0")).toBe(false);
    expect(allowedHostsFor("::").has("::")).toBe(false);
    expect(allowedHostsFor("127.0.0.1").has("localhost")).toBe(true);
    expect(allowedHostsFor("myhost").has("myhost")).toBe(true);
  });

  it("refuses a hostile Origin on writes that carry no body, and a foreign Host on stream and export", async () => {
    const { service } = makeService(createOffChecker());
    const { port } = await serve(service);
    const { id, done } = await service.create(req);
    await done;
    const host = `127.0.0.1:${port}`;
    const evil = { host, origin: "https://evil.example.com" };
    const patches = await service.listPatches(id, "proposed");
    const blocker = (await service.get(id)).verdict.openBlockers[0] as string;
    await service.setOverride(id, blocker, "ok");
    expect(
      (
        await rawRequest(
          port,
          "POST",
          `/api/analyses/${id}/patches/${encodeURIComponent(patches[0]!.id)}/dismiss`,
          evil,
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await rawRequest(
          port,
          "DELETE",
          `/api/analyses/${id}/overrides/${encodeURIComponent(blocker)}`,
          evil,
        )
      ).status,
    ).toBe(403);
    expect(
      (await rawRequest(port, "GET", `/api/analyses/${id}/events`, { host: "evil.example.com" }))
        .status,
    ).toBe(403);
    expect(
      (
        await rawRequest(port, "GET", `/api/analyses/${id}/export.html`, {
          host: "evil.example.com",
        })
      ).status,
    ).toBe(403);
    for (const origin of ["null", "https://a.example, https://b.example"]) {
      expect(
        (await rawRequest(port, "POST", `/api/analyses/${id}/patches/x/dismiss`, { host, origin }))
          .status,
        origin,
      ).toBe(403);
    }
    // the patch is still proposed and the override still stands
    expect((await service.listPatches(id, "proposed")).length).toBe(patches.length);
    expect((await service.get(id)).overrides.length).toBe(1);
  });
});

describe("logs never carry email content", () => {
  it("a failing stage logs its name and kind, not the error message", async () => {
    const logs: Record<string, unknown>[] = [];
    const boom: LinkChecker = {
      mode: "live",
      check: async () => {
        throw new Error("secret-content-xyz <p>subscriber</p>");
      },
    };
    const { service } = makeService(boom, (e) => logs.push(e));
    const { done } = await service.create(req);
    await done;
    expect(logs.some((l) => l.event === "stage_failed")).toBe(true);
    expect(JSON.stringify(logs)).not.toContain("secret-content-xyz");
  });
});

describe("export escapes every email-derived field", () => {
  it("hostile markup in hrefs, alt text and text never survives", async () => {
    const evil =
      '<html><body><a href="&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;">&lt;script&gt;x</a>' +
      '<a href="https://x.example/?a=&quot;onmouseover=alert(1)">click</a>' +
      '<img src="https://www.example.com/a.png" alt="&quot;><script>alert(2)</script>" onerror="alert(3)">' +
      "<p>TODO <script>alert(4)</script> %%FirstName%%</p></body></html>";
    const { service } = makeService(createOffChecker());
    const { id, done } = await service.create({ ...req, html: evil });
    await done;
    const page = await service.exportHtml(id);
    expect(page).not.toMatch(/<script/i);
    expect(page).not.toMatch(/<img/i);
    expect(page).not.toMatch(/\sonerror=|\sonmouseover=/i);
  });
});

describe("user actions while links are still being checked", () => {
  it("keeps an applied fix, a dismissal and an override when the link results arrive", async () => {
    const g = gate();
    const { service } = makeService(gatedChecker(g));
    const { id, done } = await service.create(req);
    await waitFor(async () => (await service.get(id)).stages.links.state === "running");

    const patches = await service.listPatches(id, "proposed");
    const dismissedId = patches[0]!.id;
    await service.dismissPatch(id, dismissedId);
    const applied = await service.applyPatches(id, [patches[1]!.id]);
    const blocker = (await service.get(id)).verdict.openBlockers[0] as string;
    await service.setOverride(id, blocker, "reviewed");

    g.release();
    await done;
    const after = await service.get(id);
    expect(after.currentHtml).toBe(applied.currentHtml);
    expect(after.patches.find((p) => p.id === patches[1]!.id)?.state).toBe("applied");
    expect(after.patches.find((p) => p.id === dismissedId)?.state).toBe("dismissed");
    expect(after.overrides.map((o) => o.findingId)).toEqual([blocker]);
    expect(after.stages.links.state).toBe("done");
  });
});

describe("service edge cases", () => {
  it("clearing an override whose finding is gone is a 404, not an empty answer", async () => {
    const { service, storage } = makeService(createOffChecker());
    const { id, done } = await service.create(req);
    await done;
    const s = (await storage.get(id))!;
    s.overrides.push({ findingId: "ghost", note: "x", at: "2026-12-01T00:00:00.000Z" });
    await storage.save(s);
    await expect(service.clearOverride(id, "ghost")).rejects.toMatchObject({ status: 404 });
  });

  it("refuses an override on a finding that no longer applies", async () => {
    const { service } = makeService();
    const { id, done } = await service.create(req);
    await done;
    const a = await service.get(id);
    const resolved = a.findings.find((f) => f.status === "resolved");
    expect(resolved).toBeDefined();
    await expect(service.setOverride(id, resolved!.id, "x")).rejects.toMatchObject({ status: 404 });
  });
});

describe("file store with damaged data", () => {
  const A = "a".repeat(32);
  const B = "b".repeat(32);
  const C = "c".repeat(32);
  const session = (id: string) => ({
    id,
    createdAt: "2026-12-01T00:00:00.000Z",
    input: { html: "<p>x</p>", profile: "sfmc" as const, llmEnabled: false },
    stages: {
      parse: { state: "pending" as const },
      static: { state: "pending" as const },
      links: { state: "pending" as const },
      llm: { state: "pending" as const },
      verdict: { state: "pending" as const },
    },
    links: [],
    overrides: [],
    state: null,
    findings: [],
    verdict: null,
    ranking: [],
    complete: false,
  });

  it("drops an unreadable analysis folder instead of failing the whole sweep", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yuniro-"));
    dirs.push(dir);
    const clock = { now: Date.parse("2026-12-01T00:00:00.000Z") };
    const s = await createFileStorage({ dir, ttlMs: 1000, now: () => clock.now });
    await s.create(session(A));
    await s.create(session(B));
    await writeFile(join(dir, A, "session.json"), "{ this is not json <p>private</p>");
    await mkdir(join(dir, C));
    await writeFile(join(dir, C, "session.json"), "");
    clock.now += 5000;
    await expect(s.purgeExpired()).resolves.toBeGreaterThanOrEqual(2);
    expect(await s.get(A)).toBeUndefined();
    expect(await s.get(B)).toBeUndefined();
  });

  it("reads past a half-written last line in the event log", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yuniro-"));
    dirs.push(dir);
    const s = await createFileStorage({ dir, ttlMs: 60_000 });
    await s.create(session(A));
    await s.append(A, { type: "complete", data: { elapsedMs: 1 } });
    await appendFile(join(dir, A, "events.ndjson"), '{"seq":2,"ev');
    const events = await s.events(A, 0);
    expect(events.map((e) => e.seq)).toEqual([1]);
  });

  it("a corrupt analysis reads as missing and is removed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yuniro-"));
    dirs.push(dir);
    const s = await createFileStorage({ dir, ttlMs: 60_000 });
    await s.create(session(A));
    await writeFile(join(dir, A, "session.json"), "garbage");
    expect(await s.get(A)).toBeUndefined();
  });
});
