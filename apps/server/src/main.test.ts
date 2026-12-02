import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startServer, type Running } from "./main.js";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const quiet = (): void => undefined;

const running: Running[] = [];
const temps: string[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const t of temps.splice(0)) await rm(t, { recursive: true, force: true });
  vi.restoreAllMocks();
});

/** A copy of the project's config in a temp folder, so a test can change it. */
async function projectCopy(app: unknown, models?: unknown): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "yuniro-root-"));
  temps.push(root);
  await cp(join(repo, "config"), join(root, "config"), { recursive: true });
  await writeFile(join(root, "config", "app.json"), JSON.stringify(app));
  if (models !== undefined)
    await writeFile(join(root, "config", "models.json"), JSON.stringify(models));
  await mkdir(join(root, "fixtures"), { recursive: true });
  await cp(join(repo, "fixtures", "emails"), join(root, "fixtures", "emails"), { recursive: true });
  return root;
}

async function go(root: string): Promise<Running> {
  const r = await startServer({ root, overrides: { server: { port: 0 } }, log: quiet });
  running.push(r);
  return r;
}

describe("startServer", () => {
  it("starts from the shipped config: link checking live, memory storage, loopback only", async () => {
    const r = await go(repo);
    expect(r.config.linkCheck).toEqual({ mode: "live", acknowledgeEgress: true });
    expect(r.config.storage.mode).toBe("memory");
    const health = await (await fetch(`http://127.0.0.1:${r.port}/api/health`)).json();
    expect(health).toEqual({
      version: "0.1.0",
      linkCheckMode: "live",
      storageMode: "memory",
      aiDemo: false,
    });
  });

  it("listens on the configured host only (loopback by default)", async () => {
    const r = await go(repo);
    expect(r.config.server.host).toBe("127.0.0.1");
    const addr = r.app.server.address() as net.AddressInfo;
    expect(addr.address).toBe("127.0.0.1");
  });

  it("uses recorded link results from the named file", async () => {
    const root = await projectCopy({
      linkCheck: { mode: "recorded", recordedFile: "fixtures/emails/broken-sample.links.json" },
    });
    const r = await go(root);
    expect((await r.service.health()).linkCheckMode).toBe("recorded");
  });

  it("uses the local file store when asked, under the configured directory", async () => {
    const root = await projectCopy({ storage: { mode: "file", dataDir: "data", ttlSeconds: 60 } });
    const r = await go(root);
    expect(r.storage.mode).toBe("file");
    const { id, done } = await r.service.create({
      html: "<p>hi</p>",
      profile: "sfmc",
      llm: false,
    });
    await done;
    const saved = JSON.parse(await readFile(join(root, "data", id, "session.json"), "utf8"));
    expect(saved.id).toBe(id);
  });

  it("refuses to start with live link checking and no acknowledgement", async () => {
    const root = await projectCopy({ linkCheck: { mode: "live", acknowledgeEgress: false } });
    await expect(startServer({ root, log: quiet })).rejects.toThrow(/acknowledgeEgress/);
  });

  it("refuses to start when models.json allows a hosted provider", async () => {
    const root = await projectCopy(
      { linkCheck: { mode: "off" } },
      { activeProvider: "openrouter", allowedProviders: ["openrouter"], models: [] },
    );
    await expect(startServer({ root, log: quiet })).rejects.toThrow(/models\.json/);
  });

  it("explains a missing or broken config file in plain words", async () => {
    const root = await mkdtemp(join(tmpdir(), "yuniro-root-"));
    temps.push(root);
    await expect(startServer({ root, log: quiet })).rejects.toThrow(
      /Cannot read config\/app\.json/,
    );
    await mkdir(join(root, "config"));
    await writeFile(join(root, "config", "app.json"), "{nope");
    await expect(startServer({ root, log: quiet })).rejects.toThrow(/not valid JSON/);
  });
});

describe("the full flow opens no connection except to this server (AC-10)", () => {
  const targets: string[] = [];
  beforeEach(() => {
    targets.length = 0;
    const original = net.Socket.prototype.connect;
    vi.spyOn(net.Socket.prototype, "connect").mockImplementation(function (
      this: net.Socket,
      ...args: unknown[]
    ) {
      // Node normalizes the arguments into one array: [options, callback]
      const unwrapped = Array.isArray(args[0]) ? (args[0] as unknown[]) : args;
      const first = unwrapped[0] as
        { host?: string; port?: number; path?: string } | number | string;
      const host =
        typeof first === "object" && first !== null
          ? (first.host ?? first.path ?? "")
          : String(unwrapped[1] ?? "localhost");
      targets.push(String(host));
      return (original as (...a: unknown[]) => net.Socket).apply(this, args);
    } as never);
  });

  it("create, stream, override, fix and export on the broken sample, link checking off", async () => {
    // the shipped settings check links for real; this flow must stay on this machine, so switch that off
    const r = await go(
      await projectCopy({
        brand: "example-brand",
        server: { host: "127.0.0.1", port: 3100 },
        linkCheck: { mode: "off", acknowledgeEgress: false },
        storage: { mode: "memory", ttlSeconds: 3600 },
      }),
    );
    const base = `http://127.0.0.1:${r.port}`;
    const html = await readFile(join(repo, "fixtures/emails/broken-sample.html"), "utf8");
    const post = (path: string, body?: unknown, method = "POST") =>
      fetch(base + path, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : {},
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    const { id } = (await (await post("/api/analyses", { html })).json()) as { id: string };
    await (await fetch(`${base}/api/analyses/${id}/events`)).text();
    const analysis = (await (await fetch(`${base}/api/analyses/${id}`)).json()) as {
      verdict: { openBlockers: string[]; result: string };
    };
    expect(analysis.verdict.result).toBe("no-go");
    await post(
      `/api/analyses/${id}/overrides/${encodeURIComponent(analysis.verdict.openBlockers[0] as string)}`,
      { note: "ok" },
      "PUT",
    );
    const patches = (await (
      await fetch(`${base}/api/analyses/${id}/patches?state=proposed`)
    ).json()) as Array<{ id: string }>;
    await post(`/api/analyses/${id}/patches/apply`, { patchIds: [patches[0]!.id] });
    const exported = await fetch(`${base}/api/analyses/${id}/export.html`);
    expect(exported.status).toBe(200);
    await exported.text();

    // every connection this process opened was to the server itself
    expect(targets.length).toBeGreaterThan(0);
    for (const t of targets) expect(["127.0.0.1", "::1", "localhost"], t).toContain(t);
  });
});
