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
      "A11Y-002",
      "A11Y-003",
      "CMP-001",
      "CMP-002",
      "CONS-002",
      "IMG-001",
      "IMG-002",
      "LINK-001",
      "LINK-002",
      "LINK-003",
      "LINK-005",
      "LINK-007",
      "LINK-008",
      "LINK-009",
      "LINK-010",
      "LINK-011",
      "PRE-001",
      "SPAM-001",
      "SUBJ-001",
      "SUBJ-002",
      "SUBJ-003",
      "TOK-001",
      "TXT-001",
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
      if (o.kind === "subject") continue; // the subject has its own form
      const samples: Record<string, string> = {
        url: "https://www.example.com/replacement",
        alt: "A product photo",
        size: "16",
        linktext: "Shop the spring sale",
        fallback: "friend",
        text: "Shop the spring collection",
        color: "#222222",
        heading: "2",
        address: "100 Sample Street, Springfield, ST 12345",
        unsubscribe: "https://www.example.com/unsubscribe",
      };
      const value = samples[o.kind] as string;
      const r = buildGuidedPatch(doc, f, value);
      if (r.ok) {
        expect(html.slice(r.patch.start, r.patch.end)).toBe(r.patch.expected);
      } else {
        // the only acceptable refusal is "this part contains code"
        expect(r.message).toMatch(/code|no longer|markup|pixels|source|token/);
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

const rawFinding = (over: Partial<Finding>): Finding => ({
  id: "f1",
  ruleId: "LINK-009",
  category: "link",
  severity: "blocker",
  source: "rule",
  span: { start: 0, end: 0 },
  message: "m",
  patchIds: [],
  status: "open",
  ...over,
});

describe("more blockers take a typed value: broken and non-www links", () => {
  it.each(["LINK-001", "LINK-002", "LINK-009"])(
    "%s takes a web address, like an empty link",
    (rule) => {
      const html = page('<a href="https://brand.com/old">Shop</a>');
      const at = html.indexOf("https://brand.com/old");
      const f = rawFinding({
        ruleId: rule,
        span: { start: at, end: at + "https://brand.com/old".length },
      });
      const r = buildGuidedPatch(parse(html, sfmcProfile), f, "https://www.brand.com/new");
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
      expect(fixed).toContain('<a href="https://www.brand.com/new">Shop</a>');
      expect(guidedOffers([f])[0]).toMatchObject({ kind: "url" });
    },
  );
});

describe("personalization with no fallback: type the fallback", () => {
  const html = page("<p>Hello %%FirstName%%, welcome.</p>");

  it("is offered for the personalization finding", () => {
    const f = findingFor(html, "TOK-001");
    expect(guidedOffers([f])[0]).toMatchObject({ kind: "fallback", ruleId: "TOK-001" });
  });

  it("wraps exactly that token in an empty-value fallback, and the fix applies and clears the finding", () => {
    const f = findingFor(html, "TOK-001");
    const r = buildGuidedPatch(parse(html, sfmcProfile), f, "friend");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch.expected).toBe("%%FirstName%%");
    expect(r.patch.replacement).toBe(
      '%%=IIF(Empty(AttributeValue("FirstName")), "friend", AttributeValue("FirstName"))=%%',
    );
    const first = analyze({ html, links: [] });
    const withPatch = { ...first.state, patches: [...first.state.patches, r.patch] };
    const applied = applyPatches(withPatch, [r.patch.id]);
    expect(applied.applied).toHaveLength(1); // allowed: the edit targets the token itself
    const after = analyze({ html, links: [] }, { state: applied.state });
    expect(after.findings.filter((x) => x.ruleId === "TOK-001" && x.status === "open")).toEqual([]);
    expect(applied.state.current).toContain("%%unsub_center_url%%");
  });

  it.each([
    ["nothing", ""],
    ["a double quote", 'say "hi"'],
    ["a line break", "a\nb"],
    ["personalization syntax", "%%Other%%"],
    ["an invisible character", "fri\u200Bend"],
    ["something very long", "x".repeat(101)],
  ])("refuses a fallback with %s", (_n, value) => {
    const f = findingFor(html, "TOK-001");
    expect(buildGuidedPatch(parse(html, sfmcProfile), f, value).ok).toBe(false);
  });

  it("wraps a single AMPscript value with the typed fallback", () => {
    const amp = page('<p>%%[ SET @n = AttributeValue("Name") ]%%Hi %%=v(@n)=%%</p>');
    const f = analyze({ html: amp, links: [] }).findings.find((x) => x.ruleId === "TOK-001");
    expect(f).toBeDefined();
    const r = buildGuidedPatch(parse(amp, sfmcProfile), f!, "friend");
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.patch.replacement).toBe('%%=IIF(Empty(@n), "friend", @n)=%%');
  });

  it("refuses an AMPscript output that is not a single value, with a reason", () => {
    const amp = page('<p>%%=Concat(AttributeValue("A"), "x")=%%</p>');
    const f = analyze({ html: amp, links: [] }).findings.find((x) => x.ruleId === "TOK-001");
    if (f) {
      const r = buildGuidedPatch(parse(amp, sfmcProfile), f, "friend");
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/single value|AMPscript/i);
    }
  });
});

describe("Edit this text: a person's own wording for what the AI flagged", () => {
  const html = page("<p>Buy now, only today! This offer is great.</p>");
  const quote = "Buy now, only today!";
  const aiFinding = (span: { start: number; end: number }, over: Partial<Finding> = {}): Finding =>
    rawFinding({
      id: "ai1",
      ruleId: "LLM-NOTE",
      category: "content",
      severity: "warning",
      source: "llm",
      confidence: "medium",
      span,
      ...over,
    });
  const at = html.indexOf(quote);

  it("is offered for an open AI finding, and never for a closed one", () => {
    const f = aiFinding({ start: at, end: at + quote.length });
    expect(guidedOffers([f])[0]).toMatchObject({ kind: "text", findingId: "ai1" });
    expect(guidedOffers([{ ...f, status: "overridden" }])).toEqual([]);
  });

  it("replaces exactly the flagged words with the typed wording", () => {
    const f = aiFinding({ start: at, end: at + quote.length });
    const r = buildGuidedPatch(parse(html, sfmcProfile), f, "Shop the spring collection");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch).toMatchObject({ expected: quote, origin: "rule", state: "proposed" });
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain("<p>Shop the spring collection This offer is great.</p>");
  });

  it("writes markup characters as text, so typed words can never become tags", () => {
    const f = aiFinding({ start: at, end: at + quote.length });
    const r = buildGuidedPatch(parse(html, sfmcProfile), f, "Save <b>big</b> & more");
    expect(r.ok && r.patch.replacement).toBe("Save &lt;b&gt;big&lt;/b&gt; &amp; more");
  });

  it("refuses text that is not plain visible text: an attribute, a tag, code, or outside the page", () => {
    const attr = page(
      '<img src="https://www.example.com/a.png" width="600" height="300" alt="image1.jpg">',
    );
    const a = attr.indexOf('alt="image1.jpg"');
    expect(
      buildGuidedPatch(parse(attr, sfmcProfile), aiFinding({ start: a, end: a + 16 }), "A photo")
        .ok,
    ).toBe(false);
    const tag = html.indexOf("<p>");
    expect(
      buildGuidedPatch(parse(html, sfmcProfile), aiFinding({ start: tag, end: tag + 8 }), "x y").ok,
    ).toBe(false);
    const code = page("<p>Hi %%FirstName%%, welcome</p>");
    const c = code.indexOf("%%FirstName%%");
    expect(
      buildGuidedPatch(parse(code, sfmcProfile), aiFinding({ start: c - 3, end: c + 13 }), "Hello")
        .ok,
    ).toBe(false);
    expect(
      buildGuidedPatch(
        parse(html, sfmcProfile),
        aiFinding({ start: html.length + 5, end: html.length + 9 }),
        "x",
      ).ok,
    ).toBe(false);
  });

  it.each([
    ["nothing", ""],
    ["only spaces", "   "],
    ["a line break", "a\nb"],
    ["personalization syntax", "Hi %%name%%"],
    ["an invisible character", "a\u200Bb"],
    ["something very long", "x".repeat(501)],
  ])("refuses wording with %s", (_n, value) => {
    const f = aiFinding({ start: at, end: at + quote.length });
    expect(buildGuidedPatch(parse(html, sfmcProfile), f, value).ok).toBe(false);
  });
});

describe("review fixes: entities and backslashes", () => {
  const aiAt = (start: number, end: number): Finding =>
    rawFinding({
      id: "ai2",
      ruleId: "LLM-NOTE",
      category: "content",
      severity: "warning",
      source: "llm",
      confidence: "medium",
      span: { start, end },
    });
  const html = page("<p>Fish &amp; chips &copy; today</p>");
  const doc = () => parse(html, sfmcProfile);
  const at = (s: string) => html.indexOf(s);

  it("refuses text that starts or ends in the middle of an entity", () => {
    const amp = at("&amp;");
    expect(buildGuidedPatch(doc(), aiAt(amp + 2, amp + 8), "x y").ok).toBe(false); // starts inside &amp;
    expect(buildGuidedPatch(doc(), aiAt(amp - 5, amp + 3), "x y").ok).toBe(false); // ends inside &amp;
  });

  it("accepts text that holds a whole entity, or sits cleanly beside one", () => {
    const amp = at("&amp;");
    expect(buildGuidedPatch(doc(), aiAt(amp - 5, amp + 5), "Fish and").ok).toBe(true); // whole entity inside
    expect(buildGuidedPatch(doc(), aiAt(amp + 5, amp + 11), "chips").ok).toBe(true); // starts right after
  });

  it("refuses a backslash in a fallback, since how AMPscript reads it is not confirmed", () => {
    const tokenPage = page("<p>Hello %%FirstName%%</p>");
    const f = findingFor(tokenPage, "TOK-001");
    expect(buildGuidedPatch(parse(tokenPage, sfmcProfile), f, "a\b").ok).toBe(false);
    expect(buildGuidedPatch(parse(tokenPage, sfmcProfile), f, "valued customer").ok).toBe(true);
  });
});

describe("vague link text: type what the link should say", () => {
  const html = page(
    '<p><a href="https://www.example.com/sale" style="color:#0a4fd6;">Click here</a></p>',
  );
  const flagged = () => findingFor(html, "A11Y-002");

  it("is offered, and replaces exactly the words between the tags", () => {
    expect(guidedOffers([flagged()])[0]).toMatchObject({ kind: "linktext", ruleId: "A11Y-002" });
    const r = buildGuidedPatch(parse(html, sfmcProfile), flagged(), "Shop the spring sale");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch.expected).toBe("Click here");
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain('style="color:#0a4fd6;">Shop the spring sale</a>');
  });

  it("clears the warning once applied and re-checked", () => {
    const r = buildGuidedPatch(parse(html, sfmcProfile), flagged(), "Shop the spring sale");
    if (!r.ok) throw new Error("expected ok");
    const first = analyze({ html, links: [] });
    const applied = applyPatches({ ...first.state, patches: [...first.state.patches, r.patch] }, [
      r.patch.id,
    ]);
    const after = analyze({ html, links: [] }, { state: applied.state });
    expect(after.findings.filter((f) => f.ruleId === "A11Y-002" && f.status === "open")).toEqual(
      [],
    );
  });

  it("writes markup characters as text", () => {
    const r = buildGuidedPatch(parse(html, sfmcProfile), flagged(), "Save <b>20%</b> & more");
    expect(r.ok && r.patch.replacement).toBe("Save &lt;b&gt;20%&lt;/b&gt; &amp; more");
  });

  it.each([
    ["nothing", ""],
    ["another vague phrase", "read more"],
    ["the same vague phrase", "Click here!"],
    ["a line break", "a" + String.fromCharCode(10) + "b"],
    ["personalization syntax", "Hi %%name%%"],
    ["more than 80 characters", "x".repeat(81)],
    ["an invisible character", "Sh​op"],
  ])("refuses link text with %s", (_n, value) => {
    expect(buildGuidedPatch(parse(html, sfmcProfile), flagged(), value).ok).toBe(false);
  });

  it("refuses a link whose words sit inside other markup or code", () => {
    const nested = page(
      '<p><a href="https://www.example.com/sale"><span>Click here</span></a></p>',
    );
    const f = findingFor(nested, "A11Y-002");
    expect(buildGuidedPatch(parse(nested, sfmcProfile), f, "Shop the sale").ok).toBe(false);
    const code = page('<p><a href="https://www.example.com/sale">Click here %%x%%</a></p>');
    const f2: Finding = {
      ...rawFinding({ ruleId: "A11Y-002", category: "accessibility", severity: "warning" }),
      span: { start: code.indexOf("<a "), end: code.indexOf("</a>") + 4 },
    };
    expect(buildGuidedPatch(parse(code, sfmcProfile), f2, "Shop the sale").ok).toBe(false);
  });
});

describe("small text: type a bigger size", () => {
  const html = page(
    '<p style="font-size:13px;line-height:20px;color:#222222;">Fine print goes here.</p>',
  );
  const small = () => findingFor(html, "A11Y-005");

  it("a font-size finding asks for a size and a contrast finding asks for a color", () => {
    expect(guidedOffers([small()])[0]).toMatchObject({ kind: "size", ruleId: "A11Y-005" });
    const contrast = { ...small(), evidence: { kind: "contrast" } };
    expect(guidedOffers([contrast])[0]).toMatchObject({ kind: "color", ruleId: "A11Y-005" });
    const unknown = { ...small(), evidence: { kind: "something-else" } };
    expect(guidedOffers([unknown])).toEqual([]);
  });

  it("changes only the number in that one declaration", () => {
    const r = buildGuidedPatch(parse(html, sfmcProfile), small(), "16");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch.expected).toBe("13px");
    expect(r.patch.replacement).toBe("16px");
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain('style="font-size:16px;line-height:20px;color:#222222;"');
  });

  it("clears the warning once applied and re-checked", () => {
    const r = buildGuidedPatch(parse(html, sfmcProfile), small(), "16");
    if (!r.ok) throw new Error("expected ok");
    const first = analyze({ html, links: [] });
    const applied = applyPatches({ ...first.state, patches: [...first.state.patches, r.patch] }, [
      r.patch.id,
    ]);
    const after = analyze({ html, links: [] }, { state: applied.state });
    expect(after.findings.filter((f) => f.ruleId === "A11Y-005" && f.status === "open")).toEqual(
      [],
    );
  });

  it.each([
    ["nothing", ""],
    ["a word", "big"],
    ["a unit", "16px"],
    ["a negative number", "-4"],
    ["too small to help", "9"],
    ["absurdly large", "400"],
    ["extra decimals", "14.55"],
  ])("refuses a size of %s", (_n, value) => {
    expect(buildGuidedPatch(parse(html, sfmcProfile), small(), value).ok).toBe(false);
  });

  it("accepts one decimal, and refuses a size not written in pixels", () => {
    expect(buildGuidedPatch(parse(html, sfmcProfile), small(), "14.5").ok).toBe(true);
    const em = page('<p style="font-size:0.8em;">Tiny</p>');
    const f: Finding = {
      ...rawFinding({
        ruleId: "A11Y-005",
        category: "accessibility",
        severity: "warning",
        evidence: { kind: "font-size", size: 12.8 },
      }),
      span: { start: em.indexOf("<p "), end: em.indexOf(">", em.indexOf("<p ")) + 1 },
    };
    const r = buildGuidedPatch(parse(em, sfmcProfile), f, "16");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/pixel|px|em|source/i);
  });
});

describe("more warnings take a typed value", () => {
  it.each(["LINK-007", "LINK-008", "LINK-010", "LINK-011"])("%s takes a web address", (rule) => {
    const html = page('<a href="https://bit.ly/abc">Shop</a>');
    const at = html.indexOf("https://bit.ly/abc");
    const f = rawFinding({ ruleId: rule, severity: "warning", span: { start: at, end: at + 18 } });
    expect(guidedOffers([f])[0]).toMatchObject({ kind: "url" });
    const r = buildGuidedPatch(parse(html, sfmcProfile), f, "https://www.example.com/shop");
    expect(r.ok).toBe(true);
  });

  it("leftover placeholder text takes your wording, for text in the page", () => {
    const html = page("<p>Hello, [Insert headline here] and welcome.</p>");
    const f = findingFor(html, "TXT-001");
    expect(guidedOffers([f])[0]).toMatchObject({ kind: "text", ruleId: "TXT-001" });
    const r = buildGuidedPatch(parse(html, sfmcProfile), f, "Spring savings are here");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain("Hello, Spring savings are here and welcome.");
  });

  it("a placeholder found in the subject gets the subject form, not a text edit of the HTML", () => {
    const report = analyze({ html: page("<p>Hi</p>"), subject: "Event date TBD", links: [] });
    const f = report.findings.find((x) => x.ruleId === "TXT-001");
    expect(f).toBeDefined();
    expect(guidedOffers([f!])[0]).toMatchObject({ kind: "subject", ruleId: "TXT-001" });
  });
});

describe("on the broken sample with its recorded link results (the real findings, not hand-made ones)", () => {
  const load = async () => {
    const { readFileSync } = await import("node:fs");
    const read = (f: string) =>
      readFileSync(new URL(`../../../../fixtures/emails/${f}`, import.meta.url), "utf8");
    const html = read("broken-sample.html");
    const links = JSON.parse(read("broken-sample.links.json")) as Parameters<
      typeof analyze
    >[0]["links"];
    return { html, report: analyze({ html, links }) };
  };
  const samples: Record<string, string> = {
    url: "https://www.example.com/replacement",
    alt: "A product photo",
    size: "16",
    linktext: "Shop the spring sale",
    fallback: "friend",
    text: "Shop the spring collection",
    color: "#222222",
    heading: "2",
    address: "100 Sample Street, Springfield, ST 12345",
    unsubscribe: "https://www.example.com/unsubscribe",
  };

  it("every offered link finding (broken, not-www, redirecting, soft 404, suspicious, mismatched) builds a patch for the right link", async () => {
    const { html, report } = await load();
    const doc = parse(html, sfmcProfile);
    const linkRules = new Set([
      "LINK-001",
      "LINK-002",
      "LINK-003",
      "LINK-005",
      "LINK-007",
      "LINK-008",
      "LINK-009",
      "LINK-010",
      "LINK-011",
    ]);
    const offers = guidedOffers(report.findings).filter((o) => linkRules.has(o.ruleId));
    expect(offers.some((o) => o.ruleId === "LINK-009")).toBe(true); // the real sample has a broken link
    const problems: string[] = [];
    for (const o of offers) {
      const f = report.findings.find((x) => x.id === o.findingId)!;
      const r = buildGuidedPatch(doc, f, samples.url as string);
      const tag = `${o.ruleId} ${JSON.stringify(f.span)}`;
      if (!r.ok) {
        // a refusal is only fine when the link carries personalization code
        if (!/code/.test(r.message)) problems.push(`${tag}: ${r.message}`);
      } else if (
        html.slice(r.patch.start, r.patch.end) !== r.patch.expected ||
        !r.patch.expected.startsWith("href")
      ) {
        problems.push(`${tag}: wrong edit ${JSON.stringify(r.patch.expected)}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("every other offer on the sample also builds or is refused only for code", async () => {
    const { html, report } = await load();
    const doc = parse(html, sfmcProfile);
    for (const o of guidedOffers(report.findings)) {
      if (o.kind === "subject" || o.kind === "url") continue;
      const f = report.findings.find((x) => x.id === o.findingId)!;
      const r = buildGuidedPatch(doc, f, samples[o.kind] as string);
      if (!r.ok)
        expect(r.message, `${o.ruleId}`).toMatch(/code|markup|pixels|source|token|plain text/i);
    }
  });
});

describe("after ordinary fixes were applied, the typed fixes still point at the right text", () => {
  const read = async (f: string) => {
    const { readFileSync } = await import("node:fs");
    return readFileSync(new URL(`../../../../fixtures/emails/${f}`, import.meta.url), "utf8");
  };
  const samples: Record<string, string> = {
    url: "https://www.github.com/",
    alt: "A product photo",
    size: "16",
    linktext: "Shop the spring sale",
    fallback: "friend",
    text: "Shop the spring collection",
    color: "#222222",
    heading: "2",
    address: "100 Sample Street, Springfield, ST 12345",
    unsubscribe: "https://www.example.com/unsubscribe",
  };

  it("every offer on the broken sample builds an edit of the ORIGINAL text, applies, and clears its finding", async () => {
    const html = await read("broken-sample.html");
    const links = JSON.parse(await read("broken-sample.links.json")) as Parameters<
      typeof analyze
    >[0]["links"];
    const first = analyze({ html, links });
    const ids = first.state.patches.filter((p) => p.state === "proposed").map((p) => p.id);
    const applied = applyPatches(first.state, ids);
    expect(applied.applied.length).toBeGreaterThan(3); // real fixes were made, shifting the text
    const state = applied.state;
    const after = analyze({ html, links }, { state });
    const doc = parse(state.current, sfmcProfile); // findings point into the CURRENT text
    const stale: string[] = [];
    let built = 0;
    for (const o of guidedOffers(after.findings)) {
      if (o.kind === "subject") continue;
      const f = after.findings.find((x) => x.id === o.findingId)!;
      const r = buildGuidedPatch(doc, f, samples[o.kind] as string, state);
      if (!r.ok) {
        if (/no longer/.test(r.message)) stale.push(`${o.ruleId} ${r.message}`);
        continue;
      }
      built += 1;
      // the edit is on the original text: what it expects is really there
      expect(state.original.slice(r.patch.start, r.patch.end), o.ruleId).toBe(r.patch.expected);
      if (o.kind === "url") expect(r.patch.expected.startsWith("href"), o.ruleId).toBe(true);
    }
    expect(stale).toEqual([]);
    expect(built).toBeGreaterThan(5);
  });

  it("a broken link can be replaced by typing after other fixes shifted the text, and the finding goes away", async () => {
    const html = await read("broken-sample.html");
    const links = JSON.parse(await read("broken-sample.links.json")) as Parameters<
      typeof analyze
    >[0]["links"];
    const first = analyze({ html, links });
    const applied = applyPatches(
      first.state,
      first.state.patches.filter((p) => p.state === "proposed").map((p) => p.id),
    );
    const after = analyze({ html, links }, { state: applied.state });
    const broken = after.findings.find((f) => f.ruleId === "LINK-009" && f.status === "open");
    expect(broken).toBeDefined();
    const doc = parse(applied.state.current, sfmcProfile);
    const r = buildGuidedPatch(doc, broken!, "https://www.github.com/", applied.state);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const withPatch = { ...applied.state, patches: [...applied.state.patches, r.patch] };
    const done = applyPatches(withPatch, [r.patch.id]);
    expect(done.rejected).toEqual([]);
    expect(done.state.current).toContain('href="https://www.github.com/"');
    const again = analyze({ html, links }, { state: done.state });
    expect(again.findings.some((f) => f.id === broken!.id && f.status === "open")).toBe(false);
  });

  it("a link whose address a fix already rewrote is refused with a plain reason, not pointed at the wrong text", () => {
    const original = page('<a href="http://example.com/x">Shop</a>');
    const links = [
      {
        url: "https://example.com/x",
        state: "broken" as const,
        status: 404,
        chain: [],
        domainChanged: false,
        httpsDowngrade: false,
      },
    ];
    const first = analyze({ html: original, links });
    const applied = applyPatches(
      first.state,
      first.state.patches.filter((p) => p.state === "proposed").map((p) => p.id),
    );
    const after = analyze({ html: original, links }, { state: applied.state });
    const doc = parse(applied.state.current, sfmcProfile);
    for (const o of guidedOffers(after.findings).filter((x) => x.kind === "url")) {
      const f = after.findings.find((x) => x.id === o.findingId)!;
      const r = buildGuidedPatch(doc, f, "https://www.github.com/", applied.state);
      if (!r.ok) expect(r.message).toMatch(/already changed|no longer/);
      else expect(applied.state.original.slice(r.patch.start, r.patch.end)).toBe(r.patch.expected);
    }
  });

  it("with no applied fixes it behaves exactly as before (the state argument is optional)", () => {
    const html = page('<a href="">Shop</a>');
    const f = findingFor(html, "LINK-003");
    const plain = buildGuidedPatch(parse(html, sfmcProfile), f, "https://www.example.com/x");
    const first = analyze({ html, links: [] });
    const withState = buildGuidedPatch(
      parse(html, sfmcProfile),
      f,
      "https://www.example.com/x",
      first.state,
    );
    expect(JSON.stringify(withState)).toBe(JSON.stringify(plain));
  });
});
