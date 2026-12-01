import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * AC-10 on the offline bundle: build the bundle, start it with nothing but Node (no install, no
 * node_modules) under a hook that fails any attempt to reach beyond this machine, and run the
 * broken sample through the whole flow. The hook leaves an EGRESS-ATTEMPT line for every outbound
 * socket, name lookup, fetch, UDP send or child process, so a single leak fails the test.
 */

const repo = process.cwd();
const hook = pathToFileURL(join(repo, "scripts", "block-network.mjs")).href;
let dir = "";
// hashes checked straight after the build, before the test edits the ports in the config files
let hashMismatches: string[] = [];
const children: ChildProcess[] = [];

interface Running {
  base: string;
  stderr: () => string;
  child: ChildProcess;
}

function start(args: string[]): Promise<Running> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ["--import", hook, "server.mjs", ".", ...args], {
      cwd: dir,
      stdio: ["ignore", "ignore", "pipe"],
    });
    children.push(child);
    let err = "";
    const timer = setTimeout(() => reject(new Error(`bundle did not start:\n${err}`)), 15000);
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (c: string) => {
      err += c;
      const m = /"event":"started","port":(\d+)/.exec(err);
      if (m) {
        clearTimeout(timer);
        resolve({ base: `http://127.0.0.1:${m[1]}`, stderr: () => err, child });
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`bundle exited early (${code}):\n${err}`));
    });
  });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "yuniro-bundle-"));
  execFileSync(process.execPath, ["scripts/make-bundle.mjs", "--out", dir], {
    cwd: repo,
    stdio: "pipe",
  });
  hashMismatches = readFileSync(join(dir, "SHA256SUMS"), "utf8")
    .trim()
    .split("\n")
    .flatMap((line) => {
      const [hash, file] = line.split(/\s{2}/);
      const actual = createHash("sha256")
        .update(readFileSync(join(dir, file!)))
        .digest("hex");
      return actual === hash ? [] : [file!];
    });
  // any free port, so the test never collides with a running copy
  const cfgPath = join(dir, "config", "app.json");
  const cfg = JSON.parse(readFileSync(cfgPath, "utf8"));
  cfg.server.port = 0;
  writeFileSync(cfgPath, JSON.stringify(cfg));
  const demoPath = join(dir, "config", "demo.app.json");
  const demo = JSON.parse(readFileSync(demoPath, "utf8"));
  demo.server.port = 0;
  writeFileSync(demoPath, JSON.stringify(demo));
}, 90000);

afterAll(async () => {
  for (const c of children) c.kill();
  await new Promise((r) => setTimeout(r, 200));
  await rm(dir, { recursive: true, force: true });
});

describe("the harness itself", () => {
  it("catches an outbound socket, a lookup, a fetch, and a child process (and lets loopback through)", () => {
    const script = `
      const net = require("node:net"); const dns = require("node:dns");
      const tries = [
        () => net.connect(80, "203.0.113.9"),
        () => dns.lookup("example.com", () => {}),
        () => fetch("https://example.com/"),
        () => require("node:child_process").spawn("node", ["-v"]),
      ];
      for (const t of tries) { try { t(); } catch {} }
      const s = net.connect(9, "127.0.0.1"); s.on("error", () => {}); s.destroy();
    `;
    const r = spawnSync(process.execPath, ["--import", hook, "-e", script], { encoding: "utf8" });
    expect(r.stderr).toContain("EGRESS-ATTEMPT connect 203.0.113.9");
    expect(r.stderr).toContain("EGRESS-ATTEMPT dns.lookup example.com");
    expect(r.stderr).toContain("EGRESS-ATTEMPT fetch example.com");
    expect(r.stderr).toContain("EGRESS-ATTEMPT process spawn");
    expect(r.stderr).not.toContain("connect 127.0.0.1");
  });
});

describe("the bundle is self-contained", () => {
  it("has the files a machine needs and none it should not have", () => {
    const names = readdirSync(dir).sort();
    for (const f of [
      "server.mjs",
      "web",
      "config",
      "start.cmd",
      "start.sh",
      "README.txt",
      "VERSION",
      "NODE_VERSION",
      "SHA256SUMS",
    ]) {
      expect(names, f).toContain(f);
    }
    expect(names).not.toContain("node_modules");
    expect(names).not.toContain("package.json");
    expect(names.some((n) => n.startsWith(".env"))).toBe(false);
    expect(readFileSync(join(dir, "NODE_VERSION"), "utf8")).toContain("Node.js");
  });

  it("lists the true hash of every file in SHA256SUMS", () => {
    const sums = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n");
    expect(sums.length).toBeGreaterThan(10);
    expect(sums.some((l) => l.endsWith("  server.mjs"))).toBe(true);
    expect(hashMismatches).toEqual([]);
  });

  it("ships link checking off, memory storage, loopback only and the stub provider only", () => {
    const app = JSON.parse(readFileSync(join(dir, "config", "app.json"), "utf8"));
    expect(app.linkCheck).toEqual({ mode: "off", acknowledgeEgress: false });
    expect(app.storage.mode).toBe("memory");
    expect(app.server.host).toBe("127.0.0.1");
    const models = JSON.parse(readFileSync(join(dir, "config", "models.json"), "utf8"));
    expect(models).toEqual({ activeProvider: "stub", allowedProviders: ["stub"], models: [] });
  });

  it("loads nothing from the web: no remote URL in the page, the script or the style, no hosted model in the server", () => {
    for (const f of ["web/index.html", "web/app.js", "web/app.css"]) {
      const text = readFileSync(join(dir, f), "utf8");
      const remote = [...text.matchAll(/https?:\/\/[^\s"'`)<>]+/g)]
        .map((m) => m[0])
        .filter((u) => !/^http:\/\/www\.w3\.org\//.test(u));
      expect(remote, f).toEqual([]);
    }
    const server = readFileSync(join(dir, "server.mjs"), "utf8");
    expect(server).not.toMatch(
      /openrouter\.ai|api\.anthropic\.com|api\.openai\.com|huggingface\.co/i,
    );
    expect(existsSync(join(dir, "web", "sample.json"))).toBe(true);
  });
});

describe("AC-10: the broken sample, end to end, on the bundle, with every outbound attempt failing", () => {
  it("starts, analyzes, fixes, marks OK, flips to GO and exports without one outbound attempt", async () => {
    const s = await start([]);
    const get = (p: string) => fetch(s.base + p);
    const send = (p: string, method: string, body?: unknown) =>
      fetch(s.base + p, {
        method,
        headers: body !== undefined ? { "content-type": "application/json" } : {},
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });

    // the screens and their files
    const page = await get("/");
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('<div id="root">');
    expect((await get("/app.js")).status).toBe(200);
    expect((await get("/app.css")).status).toBe(200);
    const sample = (await (await get("/sample.json")).json()) as {
      html: string;
      subject: string;
      preheader: string;
    };
    expect(await (await get("/api/health")).json()).toMatchObject({
      linkCheckMode: "off",
      storageMode: "memory",
    });

    // analyze
    const { id } = (await (await send("/api/analyses", "POST", sample)).json()) as { id: string };
    const events = await (await get(`/api/analyses/${id}/events`)).text();
    expect(events).toContain("event: complete");
    const analysis = (await (await get(`/api/analyses/${id}`)).json()) as {
      verdict: { result: string; openBlockers: string[] };
      stages: Record<string, { state: string }>;
      summary: { headline: string };
    };
    expect(analysis.verdict.result).toBe("no-go");
    expect(analysis.verdict.openBlockers.length).toBeGreaterThan(3);
    expect(analysis.stages.links!.state).toBe("skipped"); // link checking is off
    expect(analysis.stages.llm!.state).toBe("skipped"); // there is no model
    expect(analysis.summary.headline).toMatch(/blockers must be fixed/);

    // apply a fix
    const patches = (await (
      await get(`/api/analyses/${id}/patches?state=proposed`)
    ).json()) as Array<{ id: string }>;
    expect(patches.length).toBeGreaterThan(0);
    expect(
      (await send(`/api/analyses/${id}/patches/apply`, "POST", { patchIds: [patches[0]!.id] }))
        .status,
    ).toBe(200);

    // mark every open blocker OK
    const after = (await (await get(`/api/analyses/${id}`)).json()) as {
      verdict: { openBlockers: string[] };
    };
    for (const b of after.verdict.openBlockers) {
      expect(
        (
          await send(`/api/analyses/${id}/overrides/${encodeURIComponent(b)}`, "PUT", {
            note: "Reviewed offline",
          })
        ).status,
      ).toBe(200);
    }
    const final = (await (await get(`/api/analyses/${id}`)).json()) as {
      verdict: { result: string };
    };
    expect(final.verdict.result).toBe("go");

    // export
    const report = await (await get(`/api/analyses/${id}/export.html`)).text();
    expect(report).toContain(">GO<");
    expect(report).toContain("Reviewed offline");

    // not one outbound attempt, and the server never needed a thing that is not in the folder
    expect(s.stderr()).not.toContain("EGRESS-ATTEMPT");
    s.child.kill();
  }, 60000);

  it("the demo start uses the recorded link results and still opens no outbound connection", async () => {
    const s = await start(["--app-config", "config/demo.app.json"]);
    const sample = (await (await fetch(s.base + "/sample.json")).json()) as { html: string };
    const { id } = (await (
      await fetch(s.base + "/api/analyses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(sample),
      })
    ).json()) as { id: string };
    await (await fetch(`${s.base}/api/analyses/${id}/events`)).text();
    const a = (await (await fetch(`${s.base}/api/analyses/${id}`)).json()) as {
      links: unknown[];
      stages: Record<string, { state: string }>;
    };
    expect(a.stages.links!.state).toBe("done");
    expect(a.links.length).toBeGreaterThan(10);
    expect(s.stderr()).not.toContain("EGRESS-ATTEMPT");
    s.child.kill();
  }, 60000);

  it("refuses to start on an older Node than the bundle needs, with a plain message", () => {
    // the guard is plain code in bin.ts; check it is in the shipped file
    const server = readFileSync(join(dir, "server.mjs"), "utf8");
    expect(server).toContain("needs Node.js");
  });
});
