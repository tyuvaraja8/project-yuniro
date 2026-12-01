import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrandConfigSchema } from "@yuniro/engine";
import { createOffChecker } from "@yuniro/engine/network";
import { createApp, type App } from "./http.js";
import { createAnalysisService } from "./service.js";
import { createLiveStaticFiles, loadStaticFiles } from "./static.js";
import { createMemoryStorage } from "./storage/memory.js";

const apps: App[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function webDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "yuniro-web-"));
  dirs.push(dir);
  await writeFile(
    join(dir, "index.html"),
    "<!doctype html><title>app</title><script src=/app.js></script>",
  );
  await writeFile(join(dir, "app.js"), "console.log(1)");
  await writeFile(join(dir, "app.css"), "body{}");
  await writeFile(join(dir, "sample.json"), '{"html":"<p>x</p>"}');
  await mkdir(join(dir, "sub"));
  await writeFile(join(dir, "sub", "deep.js"), "1");
  await writeFile(join(dir, "notes.exe"), "nope");
  return dir;
}

async function serve(staticFiles?: Awaited<ReturnType<typeof loadStaticFiles>>) {
  const service = createAnalysisService({
    storage: createMemoryStorage({ ttlMs: 60_000 }),
    checker: createOffChecker(),
    brand: BrandConfigSchema.parse({ brand: "t" }),
  });
  const app = createApp({
    service,
    host: "127.0.0.1",
    port: 0,
    ...(staticFiles ? { staticFiles } : {}),
  });
  apps.push(app);
  const { port } = await app.listen();
  return `http://127.0.0.1:${port}`;
}

describe("loadStaticFiles", () => {
  it("reads the web build into memory, with types, and skips unknown file types", async () => {
    const files = await loadStaticFiles(await webDir());
    expect([...files.keys()].sort()).toEqual([
      "app.css",
      "app.js",
      "index.html",
      "sample.json",
      "sub/deep.js",
    ]);
    expect(files.get("app.js")!.type).toContain("javascript");
    expect(files.get("index.html")!.type).toContain("text/html");
  });

  it("returns nothing for a folder that does not exist", async () => {
    expect((await loadStaticFiles(join(tmpdir(), "no-such-yuniro-dir"))).size).toBe(0);
  });
});

describe("serving the web build", () => {
  it("serves the app at / with a policy that allows only this server, plus data images", async () => {
    const base = await serve(await loadStaticFiles(await webDir()));
    const r = await fetch(base + "/");
    expect(r.status).toBe(200);
    expect(r.headers.get("content-type")).toContain("text/html");
    const csp = r.headers.get("content-security-policy")!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("img-src data:");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).not.toMatch(/https?:|\*/);
    expect(r.headers.get("cache-control")).toContain("no-store");
  });

  it("serves bundled files by exact name", async () => {
    const base = await serve(await loadStaticFiles(await webDir()));
    expect(await (await fetch(base + "/app.js")).text()).toBe("console.log(1)");
    expect((await fetch(base + "/app.css")).headers.get("content-type")).toContain("text/css");
    expect((await fetch(base + "/sub/deep.js")).status).toBe(200);
    expect(((await (await fetch(base + "/sample.json")).json()) as { html: string }).html).toBe(
      "<p>x</p>",
    );
  });

  it("never serves anything that was not in the build folder, however the path is spelled", async () => {
    const base = await serve(await loadStaticFiles(await webDir()));
    for (const p of [
      "/notes.exe",
      "/..%2fapp.js",
      "/%2e%2e/%2e%2e/secret.txt", // (URL parsing turns "/%2e%2e/app.js" into "/app.js", a bundled file)
      "/sub/../../x",
      "/app.js/",
      "//app.js",
      "/nope.js",
    ]) {
      const r = await fetch(base + p, { redirect: "manual" });
      expect([404, 400], p).toContain(r.status);
    }
  });

  it("keeps the API and the raw page working beside it", async () => {
    const base = await serve(await loadStaticFiles(await webDir()));
    expect((await fetch(base + "/api/health")).status).toBe(200);
    expect((await fetch(base + "/raw")).status).toBe(200);
  });

  it("without a web build, / still redirects to the raw page", async () => {
    const base = await serve();
    const r = await fetch(base + "/", { redirect: "manual" });
    expect(r.status).toBe(302);
    expect(r.headers.get("location")).toBe("/raw");
  });

  it("only answers GET for static files", async () => {
    const base = await serve(await loadStaticFiles(await webDir()));
    const r = await fetch(base + "/app.js", { method: "POST" });
    expect(r.status).toBe(404);
  });
});

describe("HEAD requests", () => {
  it("answers HEAD for the app and its files with the headers and no body", async () => {
    const base = await serve(await loadStaticFiles(await webDir()));
    for (const p of ["/", "/app.js"]) {
      const r = await fetch(base + p, { method: "HEAD" });
      expect(r.status, p).toBe(200);
      expect(Number(r.headers.get("content-length"))).toBeGreaterThan(0);
      expect(await r.text()).toBe("");
    }
    expect((await fetch(base + "/nope.js", { method: "HEAD" })).status).toBe(404);
  });
});

describe("the live source used while working on the screens", () => {
  it("serves a changed file on the next request, without a restart, and still only exact names", async () => {
    const dir = await webDir();
    const service = createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createOffChecker(),
      brand: BrandConfigSchema.parse({ brand: "t" }),
    });
    const app = createApp({
      service,
      host: "127.0.0.1",
      port: 0,
      staticFiles: createLiveStaticFiles(dir),
    });
    apps.push(app);
    const { port } = await app.listen();
    const base = `http://127.0.0.1:${port}`;

    expect(await (await fetch(base + "/app.css")).text()).toBe("body{}");
    await writeFile(join(dir, "app.css"), "body{color:red}");
    expect(await (await fetch(base + "/app.css")).text()).toBe("body{color:red}");
    await writeFile(join(dir, "new.css"), "a{}");
    expect((await fetch(base + "/new.css")).status).toBe(200);
    await rm(join(dir, "new.css"));
    expect((await fetch(base + "/new.css")).status).toBe(404);
    for (const p of ["/notes.exe", "/..%2fapp.js", "/%2e%2e/%2e%2e/secret.txt", "//app.js"]) {
      expect([404, 400], p).toContain((await fetch(base + p, { redirect: "manual" })).status);
    }
  });

  it("serves nothing (and does not fail) when the folder does not exist yet", async () => {
    const live = createLiveStaticFiles(join(tmpdir(), "no-such-yuniro-live-dir"));
    expect(await live.get("index.html")).toBeUndefined();
  });
});
