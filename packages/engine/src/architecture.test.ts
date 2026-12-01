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

const importsOf = (file: string): string[] =>
  [...readFileSync(file, "utf8").matchAll(/(?:from|import)\s+["']([^"']+)["']/g)].map(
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
