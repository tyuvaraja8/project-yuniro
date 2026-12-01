import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL("./", import.meta.url));

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith(".ts") ? [p] : [];
  });
}

// static imports, dynamic import("x") and require("x") are all seen
const importsOf = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/(?:from|import|require)\s*\(?\s*["']([^"']+)["']/g)].map(
    (m) => m[1] as string,
  );

const files = walk(srcDir).filter((f) => !f.endsWith(".test.ts"));
const rel = (f: string) => relative(srcDir, f).replace(/\\/g, "/");

describe("architecture rules (CLAUDE.md hard rules 1 and 12)", () => {
  it("verdict/ and checks/ never import from llm/", () => {
    for (const f of files.filter((f) => /^(verdict|checks)\//.test(rel(f)))) {
      for (const i of importsOf(f)) expect(i, rel(f)).not.toMatch(/(^|\/)llm(\/|$)/);
    }
  });

  it("the engine has no web-framework, platform or app imports", () => {
    const forbidden =
      /^(@vercel\/|next($|\/)|express|hono|fastify|react|\.\.\/\.\.\/\.\.\/apps|.*\/apps\/)/;
    for (const f of files) {
      for (const i of importsOf(f)) expect(i, rel(f)).not.toMatch(forbidden);
    }
  });

  it("only the engine's declared dependencies are imported from node_modules", () => {
    const allowed = new Set(["zod", "htmlparser2"]);
    for (const f of files) {
      for (const i of importsOf(f)) {
        if (i.startsWith(".") || i.startsWith("node:")) continue;
        expect(allowed.has(i), `${rel(f)} imports ${i}`).toBe(true);
      }
    }
  });
});

describe("offline by construction (ADR-006)", () => {
  const inNetworkModule = (f: string) => /^network\//.test(rel(f));
  const outside = files.filter((f) => !inNetworkModule(f));

  const NETWORK_MODULES =
    /^(node:)?(http|https|http2|net|tls|dns|dgram|child_process|worker_threads|cluster|vm|inspector|undici|axios|got|node-fetch|ws|socket\.io(-client)?)(\/.*)?$/;
  const NETWORK_CALLS =
    /\bfetch\s*\(|\bXMLHttpRequest\b|\bnew\s+WebSocket\b|\bnew\s+EventSource\b|\bsendBeacon\b/;

  it("no source file outside src/network/ imports a network or process module", () => {
    for (const f of outside) {
      for (const i of importsOf(f)) expect(i, rel(f)).not.toMatch(NETWORK_MODULES);
    }
  });

  it("no source file outside src/network/ calls fetch or opens a socket-like API", () => {
    for (const f of outside) {
      const code = readFileSync(f, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/(^|[^:])\/\/.*$/gm, "$1");
      expect(code, rel(f)).not.toMatch(NETWORK_CALLS);
    }
  });

  it("nothing outside src/network/ imports the network module", () => {
    for (const f of outside) {
      for (const i of importsOf(f)) expect(i, rel(f)).not.toMatch(/(^|\/)network(\/|$)/);
    }
  });

  it("the engine's main entry stays pure: it does not re-export the network module", () => {
    const entry = readFileSync(join(srcDir, "index.ts"), "utf8");
    expect(entry).not.toMatch(/network/);
    const pkg = JSON.parse(readFileSync(join(srcDir, "../package.json"), "utf8")) as {
      exports: Record<string, string>;
    };
    expect(pkg.exports["."]).toBe("./src/index.ts");
    expect(pkg.exports["./network"]).toBe("./src/network/index.ts");
  });

  it("the network module is the only place with a socket, and it uses only node built-ins plus htmlparser2", () => {
    const networkFiles = files.filter(inNetworkModule);
    expect(networkFiles.length).toBeGreaterThan(5);
    for (const f of networkFiles) {
      for (const i of importsOf(f)) {
        if (i.startsWith(".")) continue;
        expect(
          i.startsWith("node:") || i === "htmlparser2" || i === "zod",
          `${rel(f)} imports ${i}`,
        ).toBe(true);
      }
    }
  });

  it("the engine declares no HTTP client dependency", () => {
    const pkg = JSON.parse(readFileSync(join(srcDir, "../package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
    };
    for (const dep of Object.keys(pkg.dependencies ?? {})) expect(dep).not.toMatch(NETWORK_MODULES);
  });
});
