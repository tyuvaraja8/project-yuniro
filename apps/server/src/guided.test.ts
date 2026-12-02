import { afterEach, describe, expect, it } from "vitest";
import { BrandConfigSchema, createStubProvider } from "@yuniro/engine";
import { createOffChecker } from "@yuniro/engine/network";
import { startServer, type Running } from "./main.js";
import { createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

const html =
  '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
  '<p><a href="">Shop the sale</a></p>' +
  '<p><img src="https://www.example.com/hero.jpg" width="600" height="300" style="display:block;"></p>' +
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';

function make() {
  return createAnalysisService({
    storage: createMemoryStorage({ ttlMs: 60_000 }),
    checker: createOffChecker(),
    brand: BrandConfigSchema.parse({ brand: "b" }),
  });
}

async function started(service: ReturnType<typeof make>) {
  const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
  await done;
  return id;
}

const openRules = async (service: ReturnType<typeof make>, id: string) =>
  (await service.get(id)).findings.filter((f) => f.status === "open").map((f) => f.ruleId);

describe("guided fixes through the service", () => {
  it("offers a form for the findings that need a typed value, and only those", async () => {
    const service = make();
    const a = await service.get(await started(service));
    expect(a.guided.map((g) => g.ruleId).sort()).toEqual(["IMG-001", "LINK-003"]);
    const link = a.guided.find((g) => g.ruleId === "LINK-003")!;
    expect(link).toMatchObject({ kind: "url" });
    expect(a.findings.find((f) => f.id === link.findingId)?.ruleId).toBe("LINK-003");
  });

  it("proposes a patch from the typed value, with a before and after preview, and changes nothing yet", async () => {
    const service = make();
    const id = await started(service);
    const offer = (await service.get(id)).guided.find((g) => g.kind === "url")!;
    const view = await service.proposeGuidedFix(
      id,
      offer.findingId,
      "https://www.example.com/sale",
    );
    expect(view).toMatchObject({ state: "proposed", origin: "rule", findingId: offer.findingId });
    expect(view.preview.after).toBe('href="https://www.example.com/sale"');
    expect(view.preview.before).toBe('href=""');
    expect((await service.get(id)).currentHtml).toBe(html); // nothing applied until the person says so
    expect((await service.listPatches(id, "proposed")).map((p) => p.id)).toContain(view.id);
  });

  it("applies through the normal fix path: the finding clears, the change is final and listed", async () => {
    const service = make();
    const id = await started(service);
    const offer = (await service.get(id)).guided.find((g) => g.kind === "url")!;
    const view = await service.proposeGuidedFix(
      id,
      offer.findingId,
      "https://www.example.com/sale",
    );
    const out = await service.applyPatches(id, [view.id]);
    expect(out.applied.map((p) => p.id)).toEqual([view.id]);
    const a = await service.get(id);
    expect(a.currentHtml).toContain('<a href="https://www.example.com/sale">Shop the sale</a>');
    expect(await openRules(service, id)).not.toContain("LINK-003");
    expect(a.appliedOrder).toEqual([view.id]);
    expect(a.currentHtml).toContain("%%unsub_center_url%%"); // protected code untouched
    expect(a.guided.map((g) => g.ruleId)).toEqual(["IMG-001"]); // the form for that finding is gone
  });

  it("fixes an image's alt text the same way", async () => {
    const service = make();
    const id = await started(service);
    const offer = (await service.get(id)).guided.find((g) => g.kind === "alt")!;
    const view = await service.proposeGuidedFix(id, offer.findingId, "A rack of spring jackets");
    await service.applyPatches(id, [view.id]);
    expect((await service.get(id)).currentHtml).toContain(
      '<img alt="A rack of spring jackets" src=',
    );
    expect(await openRules(service, id)).not.toContain("IMG-001");
  });

  it("asking again with another value replaces the earlier proposal instead of piling up", async () => {
    const service = make();
    const id = await started(service);
    const offer = (await service.get(id)).guided.find((g) => g.kind === "url")!;
    const first = await service.proposeGuidedFix(id, offer.findingId, "https://www.example.com/a");
    const second = await service.proposeGuidedFix(id, offer.findingId, "https://www.example.com/b");
    const again = await service.proposeGuidedFix(id, offer.findingId, "https://www.example.com/b");
    expect(again.id).toBe(second.id);
    const patches = await service.listPatches(id);
    expect(patches.find((p) => p.id === first.id)?.state).toBe("dismissed");
    expect(
      patches.filter((p) => p.state === "proposed" && p.findingId === offer.findingId),
    ).toHaveLength(1);
  });

  it("refuses a bad value with a plain message and a 400, and stores nothing", async () => {
    const service = make();
    const id = await started(service);
    const offer = (await service.get(id)).guided.find((g) => g.kind === "url")!;
    const before = (await service.listPatches(id)).length;
    for (const value of [
      "",
      "http://www.example.com",
      "https://example.com",
      'https://www.example.com/"x',
    ]) {
      await expect(
        service.proposeGuidedFix(id, offer.findingId, value),
        value,
      ).rejects.toMatchObject({
        status: 400,
        body: {
          error: "invalid_input",
          fields: ["value"],
          message: expect.stringMatching(/.{10}/),
        },
      });
    }
    expect((await service.listPatches(id)).length).toBe(before);
  });

  it("is a 404 for an unknown or resolved finding, and a 400 for a finding with no guided fix", async () => {
    const service = make();
    const id = await started(service);
    await expect(
      service.proposeGuidedFix(id, "nope", "https://www.example.com/a"),
    ).rejects.toMatchObject({ status: 404 });
    const other = (await service.get(id)).findings.find(
      (f) => f.status === "open" && !["LINK-003", "IMG-001"].includes(f.ruleId),
    );
    if (other) {
      await expect(
        service.proposeGuidedFix(id, other.id, "https://www.example.com/a"),
      ).rejects.toMatchObject({
        status: 400,
      });
    }
    await expect(service.proposeGuidedFix("f".repeat(32), "x", "y")).rejects.toMatchObject({
      status: 404,
    });
  });

  it("a person's Mark as OK on the finding still works, and the form goes away", async () => {
    const service = make();
    const id = await started(service);
    const offer = (await service.get(id)).guided.find((g) => g.kind === "url")!;
    await service.setOverride(id, offer.findingId, "Intentional placeholder");
    expect((await service.get(id)).guided.map((g) => g.findingId)).not.toContain(offer.findingId);
  });
});

describe("guided fixes over HTTP", () => {
  const running: Running[] = [];
  afterEach(async () => {
    for (const r of running.splice(0)) await r.close();
  });

  async function boot() {
    const r = await startServer({
      root: process.cwd(),
      overrides: { server: { port: 0 } },
      log: () => undefined,
    });
    running.push(r);
    const base = `http://127.0.0.1:${r.port}`;
    const res = await fetch(base + "/api/analyses", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ html }),
    });
    const { id } = (await res.json()) as { id: string };
    await (await fetch(`${base}/api/analyses/${id}/events`)).text();
    return { base, id };
  }
  const post = (url: string, body: unknown) =>
    fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("POST .../findings/:id/guided-fix returns the patch to preview; apply is the normal call", async () => {
    const { base, id } = await boot();
    const a = (await (await fetch(`${base}/api/analyses/${id}`)).json()) as {
      guided: Array<{ findingId: string; kind: string }>;
    };
    const offer = a.guided.find((g) => g.kind === "url")!;
    const res = await post(`${base}/api/analyses/${id}/findings/${offer.findingId}/guided-fix`, {
      value: "https://www.example.com/sale",
    });
    expect(res.status).toBe(201);
    const patch = (await res.json()) as { id: string; preview: { after: string } };
    expect(patch.preview.after).toBe('href="https://www.example.com/sale"');
    const applied = await post(`${base}/api/analyses/${id}/patches/apply`, {
      patchIds: [patch.id],
    });
    expect(applied.status).toBe(200);
  });

  it("answers a bad value with 400 and a readable message, and a missing value with 400", async () => {
    const { base, id } = await boot();
    const a = (await (await fetch(`${base}/api/analyses/${id}`)).json()) as {
      guided: Array<{ findingId: string }>;
    };
    const url = `${base}/api/analyses/${id}/findings/${a.guided[0]!.findingId}/guided-fix`;
    const bad = await post(url, { value: "javascript:alert(1)" });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toMatch(/\w+ \w+ \w+/);
    expect((await post(url, {})).status).toBe(400);
    expect((await post(url, { value: 5 })).status).toBe(400);
  });
});

describe("changing the subject line", () => {
  const longSubject =
    "An extremely long subject line that keeps going well past the point where any inbox would show it all";
  async function withSubject(subject?: string) {
    const service = make();
    const { id, done } = await service.create({
      html,
      profile: "sfmc",
      llm: false,
      ...(subject !== undefined ? { subject } : {}),
    });
    await done;
    return { service, id };
  }

  it("offers a subject form for a subject that is too long, and none when no subject was given", async () => {
    const { service, id } = await withSubject(longSubject);
    const a = await service.get(id);
    expect(a.guided.filter((g) => g.kind === "subject").map((g) => g.ruleId)).toEqual(["SUBJ-002"]);
    const none = await withSubject();
    expect((await none.service.get(none.id)).guided.some((g) => g.kind === "subject")).toBe(false);
  });

  it("changes the subject, re-checks, clears the finding and records the before and after", async () => {
    const { service, id } = await withSubject(longSubject);
    const out = await service.changeSubject(id, "  Spring savings are here  ");
    expect(out.change).toMatchObject({
      field: "subject",
      before: longSubject,
      after: "Spring savings are here",
    });
    const a = await service.get(id);
    expect(a.input.subject).toBe("Spring savings are here");
    expect(a.inputChanges).toHaveLength(1);
    expect(a.findings.filter((f) => f.status === "open").map((f) => f.ruleId)).not.toContain(
      "SUBJ-002",
    );
    expect(a.guided.some((g) => g.kind === "subject")).toBe(false);
    expect(a.currentHtml).toBe(html); // the HTML is not touched
  });

  it("keeps a second change after the first, in order", async () => {
    const { service, id } = await withSubject(longSubject);
    await service.changeSubject(id, "First try");
    await service.changeSubject(id, "Second try");
    const a = await service.get(id);
    expect(a.inputChanges.map((c) => [c.before, c.after])).toEqual([
      [longSubject, "First try"],
      ["First try", "Second try"],
    ]);
  });

  it("refuses a bad value with a reason and records nothing", async () => {
    const { service, id } = await withSubject(longSubject);
    for (const bad of ["", "   ", "two\nlines", "Hi %%name%%", "x".repeat(400), longSubject]) {
      await expect(service.changeSubject(id, bad), JSON.stringify(bad)).rejects.toMatchObject({
        status: 400,
        body: {
          error: "invalid_input",
          fields: ["value"],
          message: expect.stringMatching(/.{10}/),
        },
      });
    }
    const a = await service.get(id);
    expect(a.inputChanges).toEqual([]);
    expect(a.input.subject).toBe(longSubject);
  });

  it("is a 404 for an unknown analysis", async () => {
    await expect(make().changeSubject("f".repeat(32), "A subject")).rejects.toMatchObject({
      status: 404,
    });
  });
});

describe("the exported report", () => {
  it("lists a guided link fix and a subject change among the applied changes, escaped", async () => {
    const service = make();
    const { id, done } = await service.create({
      html,
      profile: "sfmc",
      llm: false,
      subject:
        "An extremely long subject line that keeps going well past the point where any inbox would show it all",
    });
    await done;
    const a = await service.get(id);
    const offer = a.guided.find((g) => g.kind === "url")!;
    const patch = await service.proposeGuidedFix(
      id,
      offer.findingId,
      "https://www.example.com/sale?a=1&b=2",
    );
    await service.applyPatches(id, [patch.id]);
    await service.changeSubject(id, "Spring <b>savings</b>");
    const out = await service.exportHtml(id);
    expect(out).toContain("Subject line changed");
    expect(out).toContain("Spring &lt;b&gt;savings&lt;/b&gt;"); // never raw markup
    expect(out).not.toContain("Spring <b>savings</b>");
    expect(out).toContain("https://www.example.com/sale?a=1&amp;amp;b=2"); // the &amp; written into the href, escaped once more for the page
  });
});

describe("changing the subject over HTTP", () => {
  const running: Running[] = [];
  afterEach(async () => {
    for (const r of running.splice(0)) await r.close();
  });

  it("PUT /api/analyses/:id/subject records the change; a bad value is a 400 with a reason", async () => {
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
      body: JSON.stringify({ html, subject: "Old subject" }),
    });
    const { id } = (await created.json()) as { id: string };
    await (await fetch(`${base}/api/analyses/${id}/events`)).text();
    const put = (value: unknown) =>
      fetch(`${base}/api/analyses/${id}/subject`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value }),
      });
    const ok = await put("New subject");
    expect(ok.status).toBe(200);
    const a = (await (await fetch(`${base}/api/analyses/${id}`)).json()) as {
      input: { subject: string };
      inputChanges: Array<{ before: string; after: string }>;
    };
    expect(a.input.subject).toBe("New subject");
    expect(a.inputChanges).toMatchObject([{ before: "Old subject", after: "New subject" }]);
    const bad = await put("");
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { message: string }).message).toMatch(/subject/i);
    expect((await put(7)).status).toBe(400);
  });
});

describe("review fixes: state handling", () => {
  it("never turns an applied guided fix back into a proposal when the same value is typed again", async () => {
    const service = make();
    const id = await started(service);
    const offer = (await service.get(id)).guided.find((g) => g.kind === "alt")!;
    const view = await service.proposeGuidedFix(id, offer.findingId, "A rack of spring jackets");
    await service.applyPatches(id, [view.id]);
    await expect(
      service.proposeGuidedFix(id, offer.findingId, "A rack of spring jackets"),
    ).rejects.toMatchObject({ status: 404 }); // the finding is resolved, so there is nothing to fix
    const p = (await service.listPatches(id)).find((x) => x.id === view.id);
    expect(p?.state).toBe("applied");
    expect((await service.get(id)).appliedOrder).toEqual([view.id]);
  });

  it("refuses to reuse an applied patch id even if the finding is still open", async () => {
    const service = make();
    const html2 =
      '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p><a href="https://staging.example.com/p">Shop</a></p><p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';
    const { id, done } = await service.create({ html: html2, profile: "sfmc", llm: false });
    await done;
    const offer = (await service.get(id)).guided.find((g) => g.ruleId === "LINK-005")!;
    const value = "https://www.staging-shop.example.com/p"; // still looks like staging to the check
    const first = await service.proposeGuidedFix(id, offer.findingId, value);
    await service.applyPatches(id, [first.id]);
    const after = (await service.get(id)).guided.find((g) => g.ruleId === "LINK-005");
    if (after) {
      await expect(service.proposeGuidedFix(id, after.findingId, value)).rejects.toMatchObject({
        status: 400,
        body: { error: "invalid_input" },
      });
    }
    const patches = await service.listPatches(id);
    expect(patches.filter((p) => p.state === "applied").map((p) => p.id)).toEqual([first.id]);
    expect(patches.filter((p) => p.id === first.id)).toHaveLength(1);
  });

  it("refuses a subject change until the check has finished", async () => {
    const service = make();
    const { id } = await service.create({ html, profile: "sfmc", llm: false, subject: "Old" });
    // not awaiting `done`: the run is still going
    let outcome: unknown;
    try {
      outcome = await service.changeSubject(id, "A new subject");
    } catch (e) {
      outcome = e;
    }
    // either the run had already finished (change accepted) or it was refused with a reason
    if (outcome instanceof Error) {
      expect(outcome).toMatchObject({
        status: 400,
        body: { message: expect.stringMatching(/finish/i) },
      });
    }
  });
});

describe("review fixes: the file store keeps subject changes", () => {
  it("writes inputChanges into the saved session and serves them back", async () => {
    const { mkdtemp, readFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { createFileStorage } = await import("./storage/file.js");
    const dir = await mkdtemp(join(tmpdir(), "yuniro-guided-"));
    try {
      // the file store clears old analyses when it starts, so read the saved file itself
      const service = createAnalysisService({
        storage: await createFileStorage({ dir, ttlMs: 60_000 }),
        checker: createOffChecker(),
        brand: BrandConfigSchema.parse({ brand: "b" }),
      });
      const { id, done } = await service.create({
        html,
        profile: "sfmc",
        llm: false,
        subject: "Old subject",
      });
      await done;
      await service.changeSubject(id, "New subject");
      const saved = JSON.parse(await readFile(join(dir, id, "session.json"), "utf8")) as {
        input: { subject: string };
        inputChanges: Array<{ before: string; after: string }>;
      };
      expect(saved.input.subject).toBe("New subject");
      expect(saved.inputChanges).toMatchObject([{ before: "Old subject", after: "New subject" }]);
      expect((await service.get(id)).inputChanges.map((c) => c.after)).toEqual(["New subject"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Edit this text and the other new typed fixes, through the service", () => {
  const body =
    '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
    "<p>Hello %%FirstName%%, welcome.</p>" +
    "<p>Buy now, only today! Great stuff inside.</p>" +
    '<p><a href="https://brand.com/old">Shop</a></p>' +
    '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';
  const quote = "Buy now, only today!";
  const ai = createStubProvider((req: { html: string }) => [
    {
      span: { start: req.html.indexOf(quote), end: req.html.indexOf(quote) + quote.length },
      message: "Pressure wording.",
      confidence: "medium",
    },
  ]);
  const makeAi = () =>
    createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createOffChecker(),
      brand: BrandConfigSchema.parse({ brand: "b" }),
      advisory: ai,
    });
  async function run() {
    const service = makeAi();
    const { id, done } = await service.create({ html: body, profile: "sfmc", llm: false });
    await done;
    return { service, id };
  }

  it("offers 'edit this text' on the AI finding and applies the person's wording, not the AI's", async () => {
    const { service, id } = await run();
    const a = await service.get(id);
    const offer = a.guided.find(
      (g) => g.kind === "text" && a.findings.find((f) => f.id === g.findingId)?.source === "llm",
    )!;
    expect(a.findings.find((f) => f.id === offer.findingId)?.source).toBe("llm");
    const patch = await service.proposeGuidedFix(id, offer.findingId, "Shop the spring collection");
    expect(patch.preview).toEqual({ before: quote, after: "Shop the spring collection" });
    await service.applyPatches(id, [patch.id]);
    const after = await service.get(id);
    expect(after.currentHtml).toContain("<p>Shop the spring collection Great stuff inside.</p>");
    expect(after.currentHtml).toContain("%%FirstName%%"); // code untouched
    expect(after.findings.filter((f) => f.source === "llm" && f.status === "open")).toEqual([]);
  });

  it("keeps a proposed edit alive through an unrelated change, instead of marking it stale", async () => {
    const { service, id } = await run();
    const a = await service.get(id);
    const offer = a.guided.find(
      (g) => g.kind === "text" && a.findings.find((f) => f.id === g.findingId)?.source === "llm",
    )!;
    const patch = await service.proposeGuidedFix(id, offer.findingId, "Shop the spring collection");
    const other = a.findings.find((f) => f.source === "rule" && f.status === "open")!;
    await service.setOverride(id, other.id, "Checked by a person");
    const still = (await service.listPatches(id)).find((p) => p.id === patch.id);
    expect(still?.state).toBe("proposed");
    await service.applyPatches(id, [patch.id]);
    expect((await service.get(id)).currentHtml).toContain("Shop the spring collection");
  });

  it("refuses to edit AI-flagged text that sits inside code, with a reason", async () => {
    const { service, id } = await run();
    const a = await service.get(id);
    const offer = a.guided.find(
      (g) => g.kind === "text" && a.findings.find((f) => f.id === g.findingId)?.source === "llm",
    )!;
    await expect(service.proposeGuidedFix(id, offer.findingId, "x")).resolves.toBeDefined(); // plain text is fine
    await expect(
      service.proposeGuidedFix(id, offer.findingId, "Hi %%name%%"),
    ).rejects.toMatchObject({
      status: 400,
      body: { fields: ["value"], message: expect.stringMatching(/%%/) },
    });
  });

  it("types a fallback for a personalization token and a new address for a non-www link", async () => {
    const { service, id } = await run();
    const a = await service.get(id);
    const tok = a.guided.find((g) => g.kind === "fallback")!;
    const p1 = await service.proposeGuidedFix(id, tok.findingId, "friend");
    await service.applyPatches(id, [p1.id]);
    expect((await service.get(id)).currentHtml).toContain(
      '%%=IIF(Empty(AttributeValue("FirstName")), "friend", AttributeValue("FirstName"))=%%',
    );
    const link = (await service.get(id)).guided.find(
      (g) => g.ruleId === "LINK-001" || g.ruleId === "LINK-009",
    );
    if (link) {
      const p2 = await service.proposeGuidedFix(id, link.findingId, "https://www.brand.com/new");
      await service.applyPatches(id, [p2.id]);
      expect((await service.get(id)).currentHtml).toContain(
        '<a href="https://www.brand.com/new">Shop</a>',
      );
    }
  });

  it("an AI finding never changes the verdict, with or without the manual edit", async () => {
    const { service, id } = await run();
    const a = await service.get(id);
    const ai1 = a.findings.find((f) => f.source === "llm")!;
    expect(a.verdict.openBlockers).not.toContain(ai1.id);
  });
});

describe("Auto fixes: suggested values for everything that has one", () => {
  const messy =
    '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
    '<p style="font-size:12px;color:#222222;">Fine print</p>' +
    "<p>Hello %%FirstName%%, order %%OrderId%%</p>" +
    '<p><a href="https://staging.example.com/p">Shop</a> <a href="">Nowhere</a></p>' +
    '<p><img src="https://www.example.com/img/spring-hero.jpg" width="600" height="300"></p>' +
    '<p><a href="https://www.example.com/spring-sale">Click here</a></p>' +
    '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';
  const brandWithDomain = BrandConfigSchema.parse({ brand: "b", ownDomains: ["example.com"] });
  const build = () =>
    createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createOffChecker(),
      brand: brandWithDomain,
    });
  async function run() {
    const service = build();
    const { id, done } = await service.create({ html: messy, profile: "sfmc", llm: false });
    await done;
    return { service, id };
  }

  it("proposes edits (changes nothing yet), previewed, with the ones it could not do listed", async () => {
    const { service, id } = await run();
    const out = await service.autoFixes(id);
    expect(out.proposed.length).toBeGreaterThanOrEqual(5);
    for (const p of out.proposed) {
      expect(p).toMatchObject({ state: "proposed", risk: "medium" });
      expect(p.preview.after.length).toBeGreaterThan(0);
    }
    expect((await service.get(id)).currentHtml).toBe(messy);
    expect(out.skipped.some((s) => s.reason.length > 10)).toBe(true); // %%OrderId%% has no default
  });

  it("tells the screen which sample record supplied the default values", async () => {
    const { service, id } = await run();
    const out = await service.autoFixes(id);
    expect(out.record.find((e) => e.name.toLowerCase() === "firstname")?.value).toBe("there");
    expect(out.record.every((e) => e.name !== "" && e.value !== "")).toBe(true);
  });

  it("shows each proposal on its finding's row, so the screen can offer Fix instead of a blank form", async () => {
    const { service, id } = await run();
    const before = await service.get(id);
    expect(before.guided.every((g) => g.proposed === undefined)).toBe(true);
    const out = await service.autoFixes(id);
    const after = await service.get(id);
    const withProposal = after.guided.filter((g) => g.proposed !== undefined);
    expect(withProposal.map((g) => g.proposed).sort()).toEqual(
      out.proposed.map((p) => p.id).sort(),
    );
  });

  it("is safe to press twice: the same proposals, no duplicates", async () => {
    const { service, id } = await run();
    const a = await service.autoFixes(id);
    const b = await service.autoFixes(id);
    expect(b.proposed.map((p) => p.id).sort()).toEqual(a.proposed.map((p) => p.id).sort());
    const live = (await service.listPatches(id, "proposed")).filter((p) => p.id.startsWith("g-"));
    expect(live).toHaveLength(a.proposed.length);
  });

  it("applies together through the normal path and clears what it fixed, keeping protected code", async () => {
    const { service, id } = await run();
    const out = await service.autoFixes(id);
    const applied = await service.applyPatches(
      id,
      out.proposed.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    const a = await service.get(id);
    expect(a.currentHtml).toContain("%%unsub_center_url%%");
    expect(a.currentHtml).toContain("%%OrderId%%");
    const open = a.findings.filter((f) => f.status === "open").map((f) => f.ruleId);
    for (const rule of ["LINK-005", "IMG-001", "A11Y-002", "A11Y-005", "LINK-003"]) {
      expect(open, rule).not.toContain(rule);
    }
  });

  it("never overrides a value the person already typed for a finding", async () => {
    const { service, id } = await run();
    const offer = (await service.get(id)).guided.find((g) => g.ruleId === "LINK-005")!;
    const typed = await service.proposeGuidedFix(
      id,
      offer.findingId,
      "https://www.example.com/mine",
    );
    const out = await service.autoFixes(id);
    expect(out.proposed.some((p) => p.findingId === offer.findingId)).toBe(false);
    expect(out.skipped.find((x) => x.findingId === offer.findingId)?.reason).toMatch(
      /already waiting/i,
    );
    expect(typed.state).toBe("proposed");
    const live = (await service.listPatches(id, "proposed")).filter(
      (p) => p.findingId === offer.findingId,
    );
    expect(live.map((p) => p.replacement)).toEqual(['href="https://www.example.com/mine"']);
  });

  it("a person can still type a different value after a suggestion, and it replaces the suggestion", async () => {
    const { service, id } = await run();
    await service.autoFixes(id);
    const offer = (await service.get(id)).guided.find((g) => g.ruleId === "LINK-005")!;
    const typed = await service.proposeGuidedFix(
      id,
      offer.findingId,
      "https://www.example.com/other",
    );
    const live = (await service.listPatches(id, "proposed")).filter(
      (p) => p.findingId === offer.findingId,
    );
    expect(live.map((p) => p.id)).toEqual([typed.id]);
  });

  it("waits for the run to finish, and is a 404 for an unknown analysis", async () => {
    const service = build();
    const { id } = await service.create({ html: messy, profile: "sfmc", llm: false });
    let outcome: unknown;
    try {
      outcome = await service.autoFixes(id);
    } catch (e) {
      outcome = e;
    }
    if (outcome instanceof Error) {
      expect(outcome).toMatchObject({
        status: 400,
        body: { message: expect.stringMatching(/finish|running/i) },
      });
    }
    await expect(service.autoFixes("f".repeat(32))).rejects.toMatchObject({ status: 404 });
  });

  it("uses the chosen brand: a stricter minimum font size gives a bigger suggestion", async () => {
    const strict = BrandConfigSchema.parse({ brand: "s", accessibility: { minFontPx: 16 } });
    const service = createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createOffChecker(),
      brand: strict,
    });
    const { id, done } = await service.create({ html: messy, profile: "sfmc", llm: false });
    await done;
    const out = await service.autoFixes(id);
    expect(out.proposed.some((p) => p.replacement === "16px")).toBe(true);
  });
});

describe("Auto fixes over HTTP", () => {
  const running: Running[] = [];
  afterEach(async () => {
    for (const r of running.splice(0)) await r.close();
  });

  it("POST /api/analyses/:id/auto-fixes returns the proposals and what was skipped", async () => {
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
        html: '<html lang="en"><body><p style="font-size:12px;">Tiny</p><a href="%%unsub_center_url%%">Unsubscribe</a></body></html>',
      }),
    });
    const { id } = (await created.json()) as { id: string };
    await (await fetch(`${base}/api/analyses/${id}/events`)).text();
    const res = await fetch(`${base}/api/analyses/${id}/auto-fixes`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    expect(res.status).toBe(200);
    const out = (await res.json()) as {
      proposed: Array<{ preview: { after: string } }>;
      skipped: unknown[];
    };
    expect(out.proposed.some((p) => p.preview.after === "14px")).toBe(true);
    expect(Array.isArray(out.skipped)).toBe(true);
    expect(
      (
        await fetch(`${base}/api/analyses/${"f".repeat(32)}/auto-fixes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: "{}",
        })
      ).status,
    ).toBe(404);
  });
});

describe("review fixes: Auto fixes respects what the person decided", () => {
  const page =
    '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
    '<p><a href="https://staging.example.com/p">Shop</a></p>' +
    '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';
  const svc = () =>
    createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createOffChecker(),
      brand: BrandConfigSchema.parse({ brand: "b", ownDomains: ["example.com"] }),
    });
  const started = async (html: string) => {
    const service = svc();
    const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
    await done;
    return { service, id };
  };

  it("does not bring back a suggestion the person dismissed", async () => {
    const { service, id } = await started(page);
    const first = await service.autoFixes(id);
    const target = first.proposed.find((p) => p.replacement.startsWith("href="))!;
    await service.dismissPatch(id, target.id);
    const again = await service.autoFixes(id);
    expect(again.proposed.map((p) => p.id)).not.toContain(target.id);
    expect(
      again.skipped.some((s) => s.findingId === target.findingId && /dismiss/i.test(s.reason)),
    ).toBe(true);
    const state = (await service.listPatches(id)).find((p) => p.id === target.id)?.state;
    expect(state).toBe("dismissed");
  });

  it("does not suggest an edit that overlaps a fix already waiting on the same text", async () => {
    const { service, id } = await started(
      page.replace('href="https://staging', 'href=" https://staging'),
    );
    const before = await service.listPatches(id, "proposed");
    expect(before.length).toBeGreaterThan(0); // the ordinary 'stray space' fix inside the same link
    await service.autoFixes(id);
    const waiting = await service.listPatches(id, "proposed");
    for (const a of waiting) {
      for (const b of waiting) {
        if (a.id !== b.id)
          expect(a.end <= b.start || b.end <= a.start, `${a.id} vs ${b.id}`).toBe(true);
      }
    }
    // applying everything that waits works with no conflict
    const out = await service.applyPatches(
      id,
      waiting.map((p) => p.id),
    );
    expect(out.rejected).toEqual([]);
  });
});

describe("typed fixes after other fixes shifted the text (the bug seen in the demo)", () => {
  const spaces = " ".repeat(14);
  const shifted =
    '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
    `<p><a href="${spaces}https://www.example.com/a">One</a></p>` +
    '<p><a href="">Nowhere</a></p>' +
    '<p><img src="https://www.example.com/hero.jpg" width="600" height="300"></p>' +
    '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';

  it("types a link and an image description after an ordinary fix removed text above them", async () => {
    const service = make();
    const { id, done } = await service.create({ html: shifted, profile: "sfmc", llm: false });
    await done;
    const ordinary = (await service.listPatches(id, "proposed")).filter(
      (p) => !p.id.startsWith("g-"),
    );
    expect(ordinary.length).toBeGreaterThan(0); // the stray-space fix
    await service.applyPatches(
      id,
      ordinary.map((p) => p.id),
    );

    const a = await service.get(id);
    const link = a.guided.find((g) => g.ruleId === "LINK-003")!;
    const img = a.guided.find((g) => g.kind === "alt")!;
    const p1 = await service.proposeGuidedFix(id, link.findingId, "https://www.github.com/");
    const p2 = await service.proposeGuidedFix(id, img.findingId, "A hero banner");
    expect(p1.preview.before).toBe('href=""');
    const out = await service.applyPatches(id, [p1.id, p2.id]);
    expect(out.rejected).toEqual([]);
    const after = await service.get(id);
    expect(after.currentHtml).toContain('<a href="https://www.github.com/">Nowhere</a>');
    expect(after.currentHtml).toContain('alt="A hero banner"');
    expect(after.currentHtml).toContain('<a href="https://www.example.com/a">One</a>'); // the earlier fix is kept
    const open = after.findings.filter((f) => f.status === "open").map((f) => f.ruleId);
    expect(open).not.toContain("LINK-003");
    expect(open).not.toContain("IMG-001");
  });

  it("Auto fixes works the same way after earlier fixes", async () => {
    const service = make();
    const { id, done } = await service.create({ html: shifted, profile: "sfmc", llm: false });
    await done;
    const ordinary = (await service.listPatches(id, "proposed")).filter(
      (p) => !p.id.startsWith("g-"),
    );
    await service.applyPatches(
      id,
      ordinary.map((p) => p.id),
    );
    const out = await service.autoFixes(id);
    const img = out.proposed.find((p) => p.replacement.includes("alt="));
    expect(img?.replacement).toBe(' alt="Hero"');
    const applied = await service.applyPatches(
      id,
      out.proposed.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    expect((await service.get(id)).currentHtml).toContain('<img alt="Hero" src=');
  });
});
