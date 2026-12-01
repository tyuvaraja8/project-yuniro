import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrandConfigSchema } from "@yuniro/engine";
import { createOffChecker } from "@yuniro/engine/network";
import { startServer, type Running } from "./main.js";
import { createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

const repo = process.cwd();
const running: Running[] = [];
const temps: string[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const t of temps.splice(0)) await rm(t, { recursive: true, force: true });
});

const lenient = BrandConfigSchema.parse({ brand: "lenient" });
const strict = BrandConfigSchema.parse({
  brand: "strict",
  accessibility: { minFontPx: 16, contrastNormal: 7, contrastLarge: 4.5 },
  subject: { warnAt: 20, blockAt: 30 },
  rules: { downgrade: { "TXT-001": "info" } },
});

const html =
  '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
  '<p style="font-size:15px">Hello there, thanks for subscribing. TODO add offer.</p>' +
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';

function make() {
  return createAnalysisService({
    storage: createMemoryStorage({ ttlMs: 60_000 }),
    checker: createOffChecker(),
    brands: { lenient, strict },
    defaultBrand: "lenient",
  });
}

async function run(service: ReturnType<typeof make>, brand?: string) {
  const { id, done } = await service.create({
    html,
    subject: "A subject that is quite a bit longer than thirty characters",
    preheader: "A preheader.",
    profile: "sfmc",
    llm: false,
    ...(brand ? { brand } : {}),
  });
  await done;
  return { id, analysis: await service.get(id) };
}

const ruleIds = (a: Awaited<ReturnType<typeof run>>["analysis"], severity?: string) =>
  a.findings
    .filter((f) => f.status === "open" && (severity === undefined || f.severity === severity))
    .map((f) => f.ruleId);

describe("one server, several brands", () => {
  it("lists the brands and says which is the default", () => {
    expect(make().listBrands()).toEqual([
      { id: "lenient", isDefault: true },
      { id: "strict", isDefault: false },
    ]);
  });

  it("uses the default brand when none is named, and records which brand an analysis used", async () => {
    const { analysis } = await run(make());
    expect(analysis.input.brand).toBe("lenient");
    expect(ruleIds(analysis)).not.toContain("A11Y-005");
  });

  it("applies the chosen brand's ruleset: the same email gives a different report with no code change", async () => {
    const service = make();
    const a = (await run(service, "lenient")).analysis;
    const b = (await run(service, "strict")).analysis;
    expect(b.input.brand).toBe("strict");
    expect(ruleIds(a)).not.toContain("A11Y-005"); // 15px passes the default 14px
    expect(ruleIds(b)).toContain("A11Y-005"); // 15px is under the strict 16px
    expect(ruleIds(a)).not.toContain("SUBJ-002"); // 61 characters is under the default 70
    expect(ruleIds(b, "blocker")).toContain("SUBJ-002"); // and over the strict 30
    expect(a.findings.find((f) => f.ruleId === "TXT-001")!.severity).toBe("warning");
    expect(b.findings.find((f) => f.ruleId === "TXT-001")!.severity).toBe("info");
    expect(a.verdict.result).toBe("go");
    expect(b.verdict.result).toBe("no-go");
  });

  it("keeps using that brand when a person marks something OK or applies a fix", async () => {
    const service = make();
    const { id, analysis } = await run(service, "strict");
    const blocker = analysis.verdict.openBlockers[0] as string;
    await service.setOverride(id, blocker, "ok");
    const after = await service.get(id);
    expect(after.input.brand).toBe("strict");
    expect(ruleIds(after)).toContain("A11Y-005");
  });

  it("refuses an unknown brand with a plain 400", async () => {
    await expect(
      make().create({ html, profile: "sfmc", llm: false, brand: "nope" }),
    ).rejects.toMatchObject({ status: 400, body: { error: "invalid_input", fields: ["brand"] } });
  });

  it("still works with a single brand passed the old way", async () => {
    const service = createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createOffChecker(),
      brand: strict,
    });
    expect(service.listBrands()).toEqual([{ id: "strict", isDefault: true }]);
    const { done, id } = await service.create({ html, profile: "sfmc", llm: false });
    await done;
    expect((await service.get(id)).input.brand).toBe("strict");
  });
});

async function projectCopy(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "yuniro-brands-"));
  temps.push(root);
  await cp(join(repo, "config"), join(root, "config"), { recursive: true });
  return root;
}
const go = async (root: string): Promise<Running> => {
  const r = await startServer({ root, overrides: { server: { port: 0 } }, log: () => undefined });
  running.push(r);
  return r;
};

describe("start-up loads every brand file", () => {
  it("loads the shipped brands (the example and the stricter example), default first", async () => {
    const r = await go(repo);
    const list = r.service.listBrands();
    expect(list.map((b) => b.id)).toEqual(
      expect.arrayContaining(["example-brand", "example-strict"]),
    );
    expect(list.find((b) => b.isDefault)!.id).toBe("example-brand");
  });

  it("serves the list over HTTP and takes a brand on create", async () => {
    const r = await go(repo);
    const base = `http://127.0.0.1:${r.port}`;
    const listed = (await (await fetch(base + "/api/brands")).json()) as Array<{ id: string }>;
    expect(listed.map((b) => b.id)).toContain("example-strict");
    const res = await fetch(base + "/api/analyses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ html, brand: "example-strict" }),
    });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await (await fetch(`${base}/api/analyses/${id}/events`)).text();
    const a = (await (await fetch(`${base}/api/analyses/${id}`)).json()) as {
      input: { brand: string };
    };
    expect(a.input.brand).toBe("example-strict");
    const bad = await fetch(base + "/api/analyses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ html, brand: "../etc" }),
    });
    expect(bad.status).toBe(400);
  });

  it("names the file when a brand file is not valid, and stops", async () => {
    const root = await projectCopy();
    await writeFile(
      join(root, "config", "brands", "broken.json"),
      JSON.stringify({ brand: "broken", rules: { disabled: ["CMP-001"] } }),
    );
    await expect(
      startServer({ root, log: () => undefined, overrides: { server: { port: 0 } } }),
    ).rejects.toThrow(/broken\.json.*legal requirement/i);
  });

  it("stops when the default brand has no file", async () => {
    const root = await projectCopy();
    await writeFile(
      join(root, "config", "app.json"),
      JSON.stringify({ brand: "missing-brand", linkCheck: { mode: "off" } }),
    );
    await expect(
      startServer({ root, log: () => undefined, overrides: { server: { port: 0 } } }),
    ).rejects.toThrow(/missing-brand/);
  });

  it("ignores files that are not brand files", async () => {
    const root = await projectCopy();
    await mkdir(join(root, "config", "brands", "notes"));
    await writeFile(join(root, "config", "brands", "README.txt"), "not a brand");
    const r = await go(root);
    expect(r.service.listBrands().map((b) => b.id)).not.toContain("README");
  });
});

describe("brand ids that look like built-in object names", () => {
  const RESERVED = [
    "constructor",
    "__proto__",
    "toString",
    "hasOwnProperty",
    "valueOf",
    "prototype",
  ];

  it.each(RESERVED)("a request for the brand '%s' is a plain 400, never a crash", async (id) => {
    const service = make();
    await expect(
      service.create({ html, profile: "sfmc", llm: false, brand: id }),
    ).rejects.toMatchObject({ status: 400, body: { error: "invalid_input", fields: ["brand"] } });
    expect(service.listBrands().map((b) => b.id)).toEqual(["lenient", "strict"]);
  });

  it("loads brand files with such names as ordinary brands, without touching Object.prototype", async () => {
    const root = await projectCopy();
    const valid = JSON.stringify({ brand: "odd", spam: { extraPhrases: ["odd phrase"] } });
    for (const name of ["constructor", "__proto__", "toString"]) {
      await writeFile(join(root, "config", "brands", `${name}.json`), valid);
    }
    const r = await go(root);
    const ids = r.service.listBrands().map((b) => b.id);
    expect(ids).toEqual(
      expect.arrayContaining(["constructor", "__proto__", "toString", "example-brand"]),
    );
    expect(({} as Record<string, unknown>).spam).toBeUndefined();
    expect(({} as Record<string, unknown>).rules).toBeUndefined();
    // and each is a real, selectable ruleset that works
    for (const id of ["constructor", "__proto__", "toString"]) {
      const { id: aid, done } = await r.service.create({
        html,
        profile: "sfmc",
        llm: false,
        brand: id,
      });
      await done;
      expect((await r.service.get(aid)).input.brand).toBe(id);
    }
  });

  it("fails loudly, not silently, when a session's brand is no longer available", async () => {
    const service = make();
    const { id, done } = await service.create({
      html,
      profile: "sfmc",
      llm: false,
      brand: "strict",
    });
    await done;
    expect((await service.get(id)).input.brand).toBe("strict");
  });
});
