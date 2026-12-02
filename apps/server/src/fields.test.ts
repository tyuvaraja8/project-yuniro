import { afterEach, describe, expect, it } from "vitest";
import { BrandConfigSchema } from "@yuniro/engine";
import { createOffChecker } from "@yuniro/engine/network";
import { startServer, type Running } from "./main.js";
import { createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

/** The preheader form and the rest of the typed fixes, through the service and over HTTP. */

const FOOT =
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p>';
const page = (body: string, foot = FOOT): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}${foot}</body></html>`;

const svc = (brand = BrandConfigSchema.parse({ brand: "b" })) =>
  createAnalysisService({
    storage: createMemoryStorage({ ttlMs: 60_000 }),
    checker: createOffChecker(),
    brand,
  });

async function run(
  html: string,
  extra: { subject?: string; preheader?: string } = {},
  brand?: ReturnType<typeof BrandConfigSchema.parse>,
) {
  const service = svc(brand);
  const { id, done } = await service.create({ html, profile: "sfmc", llm: false, ...extra });
  await done;
  return { service, id };
}

const longPre = "A very long preview line that keeps going ".repeat(5).trim();
const NL = String.fromCharCode(10);

describe("the preheader", () => {
  it("changes it, records it, re-checks, and the finding goes", async () => {
    const { service, id } = await run(page("<p>Hi</p>"), {
      subject: "Spring picks",
      preheader: longPre,
    });
    const offer = (await service.get(id)).guided.find((g) => g.kind === "preheader")!;
    expect(offer.ruleId).toBe("PRE-001");
    expect(offer.suggested!.length).toBeLessThanOrEqual(100);
    const out = await service.changePreheader(id, offer.suggested!);
    expect(out.change).toMatchObject({
      field: "preheader",
      before: longPre,
      after: offer.suggested,
    });
    const a = await service.get(id);
    expect(a.input.preheader).toBe(offer.suggested);
    expect(a.inputChanges.map((c) => c.field)).toEqual(["preheader"]);
    expect(a.findings.some((f) => f.ruleId === "PRE-001" && f.status === "open")).toBe(false);
    expect(a.currentHtml).toBe(page("<p>Hi</p>"));
  });

  it("refuses a bad preheader with a reason and records nothing", async () => {
    const { service, id } = await run(page("<p>Hi</p>"), { preheader: longPre });
    for (const bad of ["", "   ", `two${NL}lines`, "Hi %%x%%", "x".repeat(400), longPre]) {
      await expect(service.changePreheader(id, bad), JSON.stringify(bad)).rejects.toMatchObject({
        status: 400,
        body: { fields: ["value"], message: expect.stringMatching(/.{10}/) },
      });
    }
    expect((await service.get(id)).inputChanges).toEqual([]);
  });

  it("a subject and a preheader can both change, in order, each keeping its own before and after", async () => {
    const { service, id } = await run(page("<p>Hi</p>"), {
      subject: "FLASH SALE ENDS TODAY",
      preheader: longPre,
    });
    await service.changeSubject(id, "Flash sale ends today");
    await service.changePreheader(id, "Short preview line");
    const a = await service.get(id);
    expect(a.inputChanges.map((c) => [c.field, c.after])).toEqual([
      ["subject", "Flash sale ends today"],
      ["preheader", "Short preview line"],
    ]);
  });

  it("waits for the run to finish and is a 404 for an unknown analysis", async () => {
    const service = svc();
    const { id } = await service.create({
      html: page("<p>Hi</p>"),
      profile: "sfmc",
      llm: false,
      preheader: longPre,
    });
    let outcome: unknown;
    try {
      outcome = await service.changePreheader(id, "Short preview line");
    } catch (e) {
      outcome = e;
    }
    if (outcome instanceof Error) {
      expect(outcome).toMatchObject({
        status: 400,
        body: { message: expect.stringMatching(/running|finish/i) },
      });
    }
    await expect(service.changePreheader("f".repeat(32), "x y z")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("the report names the field that changed", async () => {
    const { service, id } = await run(page("<p>Hi</p>"), { preheader: longPre });
    await service.changePreheader(id, "Short preview line");
    expect(await service.exportHtml(id)).toContain("Preheader changed");
  });
});

describe("suggested subjects", () => {
  it("offers sentence case for shouting and one mark for repeated punctuation", async () => {
    const shout = await run(page("<p>Hi</p>"), { subject: "FLASH SALE ENDS TODAY" });
    expect(
      (await shout.service.get(shout.id)).guided.find((g) => g.ruleId === "SUBJ-003")?.suggested,
    ).toBe("Flash sale ends today");
    const punct = await run(page("<p>Hi</p>"), { subject: "Huge sale on now!!!" });
    expect(
      (await punct.service.get(punct.id)).guided.find((g) => g.ruleId === "SUBJ-003")?.suggested,
    ).toBe("Huge sale on now!");
  });
});

describe("the other typed fixes, end to end", () => {
  const html = page(
    '<div style="background-color:#ffffff"><h1>Title</h1><h3>Skipped</h3><p style="font-size:16px;color:#bbbbbb">Faint</p></div>',
    "<p>Thanks</p>",
  );

  it("types a text color, a heading level, an unsubscribe link and an address, and each finding clears", async () => {
    const { service, id } = await run(html);
    const offers = (await service.get(id)).guided;
    const byRule = (r: string) => offers.find((g) => g.ruleId === r)!;
    const patches = [
      await service.proposeGuidedFix(id, byRule("A11Y-005").findingId, "#222222"),
      await service.proposeGuidedFix(id, byRule("A11Y-003").findingId, "2"),
      await service.proposeGuidedFix(id, byRule("CMP-001").findingId, "%%unsub_center_url%%"),
    ];
    const out = await service.applyPatches(
      id,
      patches.map((p) => p.id),
    );
    expect(out.rejected).toEqual([]);
    const a = await service.get(id);
    expect(a.currentHtml).toContain("color:#222222");
    expect(a.currentHtml).toContain("<h2>Skipped</h2>");
    expect(a.currentHtml).toContain('<a href="%%unsub_center_url%%">Unsubscribe</a></p></body>');
    const addr = (await service.get(id)).guided.find((g) => g.ruleId === "CMP-002")!;
    const p4 = await service.proposeGuidedFix(
      id,
      addr.findingId,
      "100 Sample Street, Springfield, ST 12345",
    );
    expect((await service.applyPatches(id, [p4.id])).rejected).toEqual([]);
    const open = (await service.get(id)).findings
      .filter((f) => f.status === "open")
      .map((f) => f.ruleId);
    for (const r of ["A11Y-005", "A11Y-003", "CMP-001", "CMP-002"])
      expect(open, r).not.toContain(r);
  });

  it("Auto fixes covers the color, the heading and both footer edits in one press", async () => {
    const named = BrandConfigSchema.parse({
      brand: "n",
      compliance: {
        addressRequired: true,
        addressPhrases: [],
        postalAddress: "100 Sample Street, Springfield, ST 12345",
      },
    });
    const { service, id } = await run(html, {}, named);
    const first = await service.autoFixes(id);
    expect(first.proposed.some((p) => p.replacement === "#222222")).toBe(true);
    expect(first.proposed.some((p) => p.replacement.startsWith("h2"))).toBe(true);
    expect(first.proposed.some((p) => p.replacement.includes("100 Sample Street"))).toBe(true);
    expect(first.proposed.some((p) => p.replacement.includes("%%unsub_center_url%%"))).toBe(true);
    const applied = await service.applyPatches(
      id,
      first.proposed.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    const open = (await service.get(id)).findings
      .filter((f) => f.status === "open")
      .map((f) => f.ruleId);
    expect(open).not.toContain("CMP-001");
    expect(open).not.toContain("CMP-002");
  });

  it("a footer edit works after another fix shifted the text above it", async () => {
    const spaced = page(
      `<p><a href="${" ".repeat(14)}https://www.example.com/a">One</a></p><p>x</p>`,
      "<p>Thanks</p>",
    );
    const { service, id } = await run(spaced);
    const ordinary = (await service.listPatches(id, "proposed")).filter(
      (p) => !p.id.startsWith("g-"),
    );
    await service.applyPatches(
      id,
      ordinary.map((p) => p.id),
    );
    const offer = (await service.get(id)).guided.find((g) => g.ruleId === "CMP-001")!;
    const view = await service.proposeGuidedFix(
      id,
      offer.findingId,
      "https://www.example.com/unsubscribe",
    );
    expect((await service.applyPatches(id, [view.id])).rejected).toEqual([]);
    expect((await service.get(id)).currentHtml).toContain(
      '<p><a href="https://www.example.com/unsubscribe">Unsubscribe</a></p></body>',
    );
  });
});

describe("the preheader over HTTP", () => {
  const running: Running[] = [];
  afterEach(async () => {
    for (const r of running.splice(0)) await r.close();
  });

  it("PUT /api/analyses/:id/preheader records the change; a bad value is a 400 with a reason", async () => {
    const r = await startServer({
      root: process.cwd(),
      overrides: { server: { port: 0 } },
      log: () => undefined,
    });
    running.push(r);
    const base = `http://127.0.0.1:${r.port}`;
    const created = await fetch(base + "/api/analyses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        html: '<html lang="en"><body><p>Hi</p><a href="%%unsub_center_url%%">Unsubscribe</a></body></html>',
        preheader: "Old preview",
      }),
    });
    const { id } = (await created.json()) as { id: string };
    await (await fetch(`${base}/api/analyses/${id}/events`)).text();
    const put = (value: unknown) =>
      fetch(`${base}/api/analyses/${id}/preheader`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value }),
      });
    expect((await put("New preview")).status).toBe(200);
    const a = (await (await fetch(`${base}/api/analyses/${id}`)).json()) as {
      input: { preheader: string };
      inputChanges: Array<{ field: string }>;
    };
    expect(a.input.preheader).toBe("New preview");
    expect(a.inputChanges[0]?.field).toBe("preheader");
    const bad = await put("");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toMatch(/preheader/i);
    expect((await put(3)).status).toBe(400);
  });
});
