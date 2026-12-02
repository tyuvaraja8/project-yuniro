import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { applyPatches } from "../patch/engine.js";
import { parse } from "../parser/parse.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import type { Finding } from "../schema/index.js";
import { buildGuidedPatch, guidedOffers, GUIDED_RULES, validateSubject } from "./guided.js";

const page = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}<p><a href="%%unsub_center_url%%">Unsubscribe</a> 1 Sample Street, Springfield 12345</p></body></html>`;

function findingFor(html: string, ruleId: string): Finding {
  const report = analyze({ html, links: [] });
  const f = report.findings.find((x) => x.ruleId === ruleId);
  if (!f) throw new Error(`no ${ruleId} finding`);
  return f;
}

const build = (html: string, ruleId: string, value: string) =>
  buildGuidedPatch(parse(html, sfmcProfile), findingFor(html, ruleId), value);

describe("which findings can be fixed with a value", () => {
  it("covers empty, placeholder and staging links, and missing or file-name alt text", () => {
    expect(Object.keys(GUIDED_RULES).sort()).toEqual([
      "IMG-001",
      "IMG-002",
      "LINK-003",
      "LINK-005",
      "SUBJ-001",
      "SUBJ-002",
    ]);
  });

  it("offers a form only for open findings of those rules", () => {
    const html = page(
      '<a href="">Shop</a><img src="https://www.example.com/a.png" width="200" height="100">',
    );
    const findings = analyze({ html, links: [] }).findings;
    const offers = guidedOffers(findings);
    expect(offers.map((o) => o.ruleId).sort()).toEqual(["IMG-001", "LINK-003"]);
    expect(offers.find((o) => o.ruleId === "LINK-003")).toMatchObject({ kind: "url" });
    expect(offers.find((o) => o.ruleId === "IMG-001")).toMatchObject({ kind: "alt" });
    const closed = findings.map((f) => ({ ...f, status: "overridden" as const }));
    expect(guidedOffers(closed)).toEqual([]);
  });
});

describe("a link: your URL replaces the empty, placeholder or staging one", () => {
  it.each([
    ["an empty link", '<a href="">Shop now</a>', "LINK-003"],
    ["a placeholder link", '<a href="#">Shop now</a>', "LINK-003"],
    ["a staging link", '<a href="https://staging.example.com/p">Shop now</a>', "LINK-005"],
  ])("fixes %s with an exact, protected-safe edit", (_n, link, rule) => {
    const html = page(link);
    const r = build(html, rule, "https://www.example.com/shop");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const p = r.patch;
    expect(p).toMatchObject({ origin: "rule", state: "proposed", risk: "low" });
    expect(html.slice(p.start, p.end)).toBe(p.expected);
    const fixed = html.slice(0, p.start) + p.replacement + html.slice(p.end);
    expect(fixed).toContain('<a href="https://www.example.com/shop">Shop now</a>');
    // everything outside the edit is byte-identical, including the unsubscribe token
    expect(fixed.slice(0, p.start)).toBe(html.slice(0, p.start));
    expect(fixed.endsWith(html.slice(p.end))).toBe(true);
    expect(fixed).toContain("%%unsub_center_url%%");
  });

  it("clears the finding once applied, and the report is re-checked", () => {
    const html = page('<a href="">Shop now</a>');
    const f = findingFor(html, "LINK-003");
    const r = buildGuidedPatch(parse(html, sfmcProfile), f, "https://www.example.com/shop");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const first = analyze({ html, links: [] });
    const withPatch = { ...first.state, patches: [...first.state.patches, r.patch] };
    const applied = applyPatches(withPatch, [r.patch.id]);
    expect(applied.applied).toHaveLength(1);
    const after = analyze({ html, links: [] }, { state: applied.state });
    expect(after.findings.filter((x) => x.ruleId === "LINK-003" && x.status === "open")).toEqual(
      [],
    );
  });

  it.each([
    ["nothing", ""],
    ["only spaces", "   "],
    ["http (not https)", "http://www.example.com/a"],
    ["no scheme", "www.example.com/a"],
    ["a space inside", "https://www.example.com/a b"],
    ["a quote", 'https://www.example.com/a"b'],
    ["angle brackets", "https://www.example.com/<a>"],
    ["a line break", "https://www.example.com/a\nb"],
    ["personalization syntax", "https://www.example.com/%%name%%"],
    ["a user name in front", "https://user@www.example.com/"],
    ["a local address", "https://localhost/a"],
    ["a private address", "https://192.168.1.4/a"],
    ["a javascript link", "javascript:alert(1)"],
  ])("refuses %s with a plain reason", (_n, value) => {
    const r = build(page('<a href="">Shop</a>'), "LINK-003", value);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message.length).toBeGreaterThan(10);
  });

  it("asks for the https://www. form when the address has no subdomain", () => {
    const r = build(page('<a href="">Shop</a>'), "LINK-003", "https://example.com/a");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/www/);
  });

  it("refuses to replace a link that carries personalization code", () => {
    const html = page('<a href="https://www.example.com/p?id=%%CustomerId%%&x=#">Shop</a>');
    const f: Finding = {
      id: "f1",
      ruleId: "LINK-003",
      category: "link",
      severity: "blocker",
      source: "rule",
      span: { start: html.indexOf("href="), end: html.indexOf("&x=#") + 4 },
      message: "m",
      patchIds: [],
      status: "open",
    };
    const r = buildGuidedPatch(parse(html, sfmcProfile), f, "https://www.example.com/ok");
    expect(r.ok).toBe(false);
  });

  it("gives the same patch id for the same value, and a different one for another", () => {
    const html = page('<a href="">Shop</a>');
    const a = build(html, "LINK-003", "https://www.example.com/a");
    const b = build(html, "LINK-003", "https://www.example.com/a");
    const c = build(html, "LINK-003", "https://www.example.com/c");
    if (!a.ok || !b.ok || !c.ok) throw new Error("expected ok");
    expect(a.patch.id).toBe(b.patch.id);
    expect(a.patch.id).not.toBe(c.patch.id);
  });
});

describe("an image: your description becomes the alt text", () => {
  const img = (extra = "") =>
    `<img src="https://www.example.com/hero.jpg" width="600" height="300"${extra} style="display:block;">`;

  it("adds an alt attribute to an image that has none", () => {
    const html = page(img());
    const r = build(html, "IMG-001", "A shopper holding a spring jacket");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain('<img alt="A shopper holding a spring jacket" src=');
    expect(r.patch.start).toBe(r.patch.end); // a pure insertion
  });

  it("replaces a file-name alt text and keeps every other attribute", () => {
    const html = page(img(' alt="hero.jpg"'));
    const r = build(html, "IMG-002", "Spring jackets on a rack");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain('alt="Spring jackets on a rack" style="display:block;"');
    expect(fixed).not.toContain('alt="hero.jpg"');
    expect(fixed).toContain('src="https://www.example.com/hero.jpg"'); // the src is untouched
  });

  it("escapes an ampersand so the attribute stays valid", () => {
    const r = build(page(img()), "IMG-001", "Salt & pepper shakers");
    expect(r.ok && r.patch.replacement).toContain("Salt &amp; pepper shakers");
  });

  it.each([
    ["nothing", ""],
    ["only spaces", "   "],
    ["a quote", 'a "quoted" word'],
    ["angle brackets", "<b>bold</b>"],
    ["a line break", "two\nlines"],
    ["personalization syntax", "Hello %%name%%"],
    ["a file name", "photo.png"],
    ["a generic word", "image"],
    ["something very long", "x".repeat(200)],
  ])("refuses %s", (_n, value) => {
    expect(build(page(img()), "IMG-001", value).ok).toBe(false);
  });
});

describe("a stale or foreign finding never produces a patch", () => {
  it("refuses a rule that has no guided fix", () => {
    const f: Finding = {
      id: "f",
      ruleId: "TOK-001",
      category: "token",
      severity: "blocker",
      source: "rule",
      span: { start: 0, end: 1 },
      message: "m",
      patchIds: [],
      status: "open",
    };
    expect(buildGuidedPatch(parse("<p>x</p>", sfmcProfile), f, "https://www.example.com").ok).toBe(
      false,
    );
  });

  it("refuses when the finding no longer points at a link or an image", () => {
    const f: Finding = {
      id: "f",
      ruleId: "LINK-003",
      category: "link",
      severity: "blocker",
      source: "rule",
      span: { start: 0, end: 3 },
      message: "m",
      patchIds: [],
      status: "open",
    };
    expect(
      buildGuidedPatch(parse("<p>nothing</p>", sfmcProfile), f, "https://www.example.com").ok,
    ).toBe(false);
  });
});

describe("on the broken sample", () => {
  it("offers a typed-value fix for the blockers that had no automatic fix, and each offer builds a safe patch", async () => {
    const { readFileSync } = await import("node:fs");
    const html = readFileSync(
      new URL("../../../../fixtures/emails/broken-sample.html", import.meta.url),
      "utf8",
    );
    const report = analyze({ html, links: [] });
    const offers = guidedOffers(report.findings);
    const rules = new Set(offers.map((o) => o.ruleId));
    expect(rules.has("LINK-003")).toBe(true);
    expect(rules.has("IMG-001")).toBe(true);
    const doc = parse(html, sfmcProfile);
    for (const o of offers) {
      const f = report.findings.find((x) => x.id === o.findingId)!;
      const value = o.kind === "url" ? "https://www.example.com/replacement" : "A product photo";
      const r = buildGuidedPatch(doc, f, value);
      if (r.ok) {
        expect(html.slice(r.patch.start, r.patch.end)).toBe(r.patch.expected);
      } else {
        // the only acceptable refusal is "this part contains code"
        expect(r.message).toMatch(/code|no longer/);
      }
    }
  });
});

describe("the subject line", () => {
  it("is offered for the two length rules, and is not an HTML patch", () => {
    expect(GUIDED_RULES["SUBJ-001"]).toBe("subject");
    expect(GUIDED_RULES["SUBJ-002"]).toBe("subject");
    const f: Finding = {
      id: "s",
      ruleId: "SUBJ-002",
      category: "subject",
      severity: "blocker",
      source: "rule",
      span: { start: 0, end: 0 },
      message: "m",
      patchIds: [],
      status: "open",
    };
    expect(guidedOffers([f])[0]).toMatchObject({ kind: "subject", findingId: "s" });
    const r = buildGuidedPatch(parse("<p>x</p>", sfmcProfile), f, "A short subject");
    expect(r.ok).toBe(false);
  });

  it("validates a new subject: one line, not blank, not huge, no code", () => {
    expect(validateSubject("A short subject")).toBeUndefined();
    expect(validateSubject("Ünïcode ✓ is fine 50% off")).toBeUndefined();
    for (const bad of [
      "",
      "   ",
      "two\nlines",
      "tab\tinside",
      "x".repeat(301),
      "Hi %%name%%",
      "bell\u0007",
    ]) {
      expect(validateSubject(bad), JSON.stringify(bad)).toMatch(/.{10}/);
    }
  });
});

describe("review fixes: harder values", () => {
  const link = page('<a href="">Shop</a>');
  const urlRefused = (value: string) => build(link, "LINK-003", value).ok;

  it.each([
    ["a backslash that browsers read as a slash", "https://www.evil.com\\.example.com/x"],
    ["a single-label host", "https://www/x"],
    ["a port that is not a number", "https://www.example.com:abc/x"],
    ["a port out of range", "https://www.example.com:99999/x"],
    ["an invisible character", "https://www.example.com/a\u200Bb"],
    ["a right-to-left override", "https://www.example.com/\u202Egpj.exe"],
    ["a non-latin lookalike host", "https://www.exаmple.com/x"],
    ["an underscore in the host", "https://www.exa_mple.com/x"],
  ])("refuses a web address with %s", (_n, value) => {
    expect(urlRefused(value)).toBe(false);
  });

  it("accepts a normal address with a port, a path, a query and a fragment", () => {
    expect(urlRefused("https://www.example.com:8443/a/b?x=1&y=2#top")).toBe(true);
    expect(urlRefused("https://shop.example.co.uk/a")).toBe(true);
    expect(urlRefused("https://www.xn--bcher-kva.example/a")).toBe(true); // punycode is fine
  });

  it("writes & as &amp; inside the href so a query cannot be read as an entity", () => {
    const r = build(link, "LINK-003", "https://www.example.com/p?a=1&lt=2&reg=3");
    expect(r.ok && r.patch.replacement).toBe(
      'href="https://www.example.com/p?a=1&amp;lt=2&amp;reg=3"',
    );
  });

  it("refuses invisible and direction-changing characters in alt text and in the subject", () => {
    const img = page('<img src="https://www.example.com/h.jpg" width="600" height="300">');
    expect(build(img, "IMG-001", "A red\u200B jacket").ok).toBe(false);
    expect(build(img, "IMG-001", "A red jacket\u202E").ok).toBe(false);
    expect(validateSubject("Sale\u200B today")).toMatch(/.{10}/);
    expect(validateSubject("Sale \u202Etoday")).toMatch(/.{10}/);
    expect(validateSubject("Family 👨\u200D👩\u200D👧 offer")).toBeUndefined(); // emoji joiners stay allowed
  });
});
