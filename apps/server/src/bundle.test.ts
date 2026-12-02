import { execFileSync, spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** Stop a server and wait until its stderr is complete (nothing can be lost in a pipe). */
async function stop(s: Running): Promise<string> {
  const closed = new Promise<void>((r) => s.child.once("close", () => r()));
  s.child.kill();
  await closed;
  return s.stderr();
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
  // the shipped settings check links for real; the end-to-end runs below must not reach the web, so
  // they use the same settings with link checking switched off
  writeFileSync(
    join(dir, "config", "offline.app.json"),
    JSON.stringify({ ...cfg, linkCheck: { mode: "off", acknowledgeEgress: false } }),
  );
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

  it("does not ship the opt-in live link demo settings", () => {
    expect(existsSync(join(dir, "config", "demo.live.app.json"))).toBe(false);
  });

  it("ships link checking on (live, acknowledged), memory storage, loopback only and the stub provider only", () => {
    const app = JSON.parse(readFileSync(join(dir, "config", "app.json"), "utf8"));
    expect(app.linkCheck).toEqual({ mode: "live", acknowledgeEgress: true });
    expect(app.storage.mode).toBe("memory");
    expect(app.server.host).toBe("127.0.0.1");
    // the two sample emails are offered from the bundle's own folder
    expect(app.demoSamplesDir).toBe("demo-samples");
    expect(existsSync(join(dir, "demo-samples"))).toBe(true);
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
    // ADR-006 (amended 2026-12-02): the one allowed hosted endpoint is the demo-only OpenRouter host,
    // named once in the provider guard. Every other hosted model stays out of the bundle, and the
    // bundle ships neither the demo config nor the demo samples, so demo mode cannot be switched on.
    expect(server).not.toMatch(/api\.anthropic\.com|api\.openai\.com|huggingface\.co/i);
    expect(server).not.toMatch(/openrouter\.ai\/api\/v1\/chat/i); // no hard-wired call target
    expect(existsSync(join(dir, "config", "profiles", "generic.json"))).toBe(true); // a second platform ships as data
    expect(existsSync(join(dir, "config", "models.demo.json"))).toBe(false);
    expect(existsSync(join(dir, "fixtures", "demo"))).toBe(false);
    // the two extra sample emails ship for the plain demo (no AI settings come with them)
    expect(existsSync(join(dir, "demo-samples", "spring-sale.html"))).toBe(true);
    expect(
      JSON.parse(readFileSync(join(dir, "config", "demo.app.json"), "utf8")).demoSamplesDir,
    ).toBe("demo-samples");
    expect(existsSync(join(dir, "config", "models.demo.json"))).toBe(false);
    expect(existsSync(join(dir, "web", "sample.json"))).toBe(true);
  });
});

describe("AC-10: the broken sample, end to end, on the bundle, with every outbound attempt failing", () => {
  it("starts, analyzes, fixes, marks OK, flips to GO and exports without one outbound attempt", async () => {
    const s = await start(["--app-config", "config/offline.app.json"]);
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
    expect(await stop(s)).not.toContain("EGRESS-ATTEMPT");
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
    expect(await stop(s)).not.toContain("EGRESS-ATTEMPT");
  }, 60000);

  it("refuses to start on an older Node than the bundle needs, with a plain message", () => {
    // the guard is plain code in bin.ts; check it is in the shipped file
    const server = readFileSync(join(dir, "server.mjs"), "utf8");
    expect(server).toContain("needs Node.js");
  });
});

describe("the hook covers more than plain require calls", () => {
  const run = (script: string) =>
    spawnSync(process.execPath, ["--import", hook, "--input-type=module", "-e", script], {
      encoding: "utf8",
    });

  it("catches named ESM imports of the same modules", () => {
    const r = run(`
      import { spawn } from "node:child_process";
      import { lookup } from "node:dns";
      import { lookup as lookup2, resolve4 } from "node:dns/promises";
      import { Resolver } from "node:dns";
      for (const t of [
        () => spawn("node", ["-v"]),
        () => lookup("example.com", () => {}),
        () => lookup2("example.com"),
        () => resolve4("example.com"),
        () => new Resolver().resolveTxt("example.com", () => {}),
      ]) { try { t(); } catch {} }
    `);
    const lines = r.stderr.split("\n").filter((l) => l.startsWith("EGRESS-ATTEMPT"));
    expect(lines.length).toBeGreaterThanOrEqual(5);
  });

  it("catches a network pipe path that is not on this machine", () => {
    const r = run(`
      import net from "node:net";
      try { net.connect("\\\\\\\\fileserver\\\\pipe\\\\x"); } catch {}
    `);
    expect(r.stderr).toContain("EGRESS-ATTEMPT connect");
  });
});

describe("the server's own link checker is caught by the hook (a real negative control)", () => {
  it("with live checking switched on and a web link in the email, the attempt is blocked and recorded", async () => {
    const probe = join(dir, "config", "live-probe.app.json");
    writeFileSync(
      probe,
      JSON.stringify({
        brand: "example-brand",
        server: { host: "127.0.0.1", port: 0 },
        linkCheck: { mode: "live", acknowledgeEgress: true },
        storage: { mode: "memory", ttlSeconds: 600 },
      }),
    );
    const s = await start(["--app-config", "config/live-probe.app.json"]);
    const html =
      '<html lang="en"><head><title>t</title></head><body><a href="https://www.example.net/probe">go</a></body></html>';
    const { id } = (await (
      await fetch(s.base + "/api/analyses", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ html }),
      })
    ).json()) as { id: string };
    await (await fetch(`${s.base}/api/analyses/${id}/events`)).text();
    const a = (await (await fetch(`${s.base}/api/analyses/${id}`)).json()) as {
      links: Array<{ state: string }>;
    };
    const err = await stop(s);
    expect(err).toContain("EGRESS-ATTEMPT");
    // and the blocked link is "unverified", never a blocker
    expect(a.links.every((l) => l.state === "unverified")).toBe(true);
  }, 60000);
});

describe("make-bundle refuses to delete anything that is not a bundle", () => {
  const make = (...args: string[]) =>
    spawnSync(process.execPath, ["scripts/make-bundle.mjs", ...args], {
      cwd: repo,
      encoding: "utf8",
    });

  it("refuses the repository itself, its parent, a drive root, and a folder that holds other files", () => {
    for (const out of [".", "..", "config", "apps/server/src", "/"]) {
      const r = make("--out", out);
      expect(r.status, out).not.toBe(0);
    }
    expect(existsSync(join(repo, "package.json"))).toBe(true);
    expect(existsSync(join(repo, "SPEC.md"))).toBe(true);
    const other = join(dir, "..", `not-a-bundle-${Date.now()}`);
    mkdirSync(other);
    writeFileSync(join(other, "precious.txt"), "keep");
    expect(make("--out", other).status).not.toBe(0);
    expect(readFileSync(join(other, "precious.txt"), "utf8")).toBe("keep");
    rmSync(other, { recursive: true, force: true });
  });

  it("fails when --out has no value, instead of quietly using another folder", () => {
    expect(make("--out").status).not.toBe(0);
  });

  it("rebuilds over an earlier bundle", () => {
    const again = join(dir, "..", `again-${Date.now()}`);
    expect(make("--out", again).status).toBe(0);
    expect(make("--out", again).status).toBe(0);
    rmSync(again, { recursive: true, force: true });
  });

  it("works when started from another folder", () => {
    const out = join(dir, "..", `elsewhere-${Date.now()}`);
    const r = spawnSync(
      process.execPath,
      [join(repo, "scripts", "make-bundle.mjs"), "--out", out],
      {
        cwd: tmpdir(),
        encoding: "utf8",
      },
    );
    expect(r.status, r.stderr).toBe(0);
    expect(existsSync(join(out, "server.mjs"))).toBe(true);
    rmSync(out, { recursive: true, force: true });
  });
});

describe("start-up arguments and the Node check", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["server.mjs", ".", ...args], {
      cwd: dir,
      encoding: "utf8",
      timeout: 15000,
    });

  it("rejects unknown flags, a missing value and the --flag=value form with a plain message", () => {
    for (const args of [
      ["--bogus"],
      ["--app-config"],
      ["--app-config=config/app.json"],
      ["--web-dir", "--app-config", "x"],
    ]) {
      const r = run(...args);
      expect(r.status, args.join(" ")).toBe(1);
      expect(r.stderr).toMatch(/Could not start: .*(unknown|needs a value|not understood)/i);
    }
  });

  it("says plainly when a settings file or folder is missing", () => {
    expect(run("--app-config", "config/nope.json").stderr).toContain(
      "Cannot read config/nope.json",
    );
  });

  it("the Node version rule is a tested function, not just a string in the bundle", async () => {
    const { nodeVersionProblem } = await import("./node-version.js");
    expect(nodeVersionProblem("22.0.0", 22)).toBeUndefined();
    expect(nodeVersionProblem("26.13.1", 22)).toBeUndefined();
    expect(nodeVersionProblem("20.11.1", 22)).toMatch(
      /needs Node\.js 22 or newer \(this is 20\.11\.1\)/,
    );
    expect(nodeVersionProblem("18.0.0", 22)).toBeDefined();
    expect(nodeVersionProblem("garbage", 22)).toBeDefined();
  });
});

describe("the bundle's start scripts and readme", () => {
  it("keeps a failed start visible on double-click, and runs the shell script through sh", () => {
    expect(readFileSync(join(dir, "start.cmd"), "utf8")).toMatch(/pause/);
    const readme = readFileSync(join(dir, "README.txt"), "utf8");
    expect(readme).toContain("sh start.sh");
    expect(readme).toMatch(/catches (accidental )?corruption|does not prove who made/i);
  });
});

describe("--live-web (used while working on the screens)", () => {
  it("is accepted, serves the page, and picks up an edited file without a restart", async () => {
    const s = await start(["--app-config", "config/offline.app.json", "--live-web"]);
    const indexPath = join(dir, "web", "index.html");
    const original = readFileSync(indexPath, "utf8");
    try {
      expect((await fetch(s.base + "/")).status).toBe(200);
      writeFileSync(indexPath, original.replace("<title>", "<title>EDITED "));
      expect(await (await fetch(s.base + "/")).text()).toContain("EDITED ");
    } finally {
      writeFileSync(indexPath, original);
      await stop(s);
    }
  }, 60000);
});
