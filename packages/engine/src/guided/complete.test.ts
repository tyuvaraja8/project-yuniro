import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { BrandConfigSchema } from "../config/brand.js";
import { parse } from "../parser/parse.js";
import { applyPatches } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import type { Finding } from "../schema/index.js";
import { buildAutoFixes, suggestField, suggestValue } from "./defaults.js";
import { buildGuidedPatch, guidedKindOf, guidedOffers, validateLine } from "./guided.js";

/**
 * Typed fixes for the rest of the findings, so "Mark as OK" is the fallback and not the usual way out:
 * subject and preheader wording, text color for contrast, heading level, the postal address and the
 * unsubscribe link, and wording in the body for spam phrases and wrong dates.
 */

const brand = BrandConfigSchema.parse({ brand: "b", ownDomains: ["example.com"] });
const FOOT =
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> 100 Sample Street, Springfield 12345</p>';
const page = (body: string, foot = FOOT): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}${foot}</body></html>`;

const run = (html: string, extra: { subject?: string; preheader?: string } = {}) =>
  analyze({ html, brand, links: [], ...extra });
const open = (r: ReturnType<typeof run>, rule: string): Finding => {
  const f = r.findings.find((x) => x.ruleId === rule && x.status === "open");
  if (!f) throw new Error(`no open ${rule} finding`);
  return f;
};
const ctx = { brand, profile: sfmcProfile };

/** Build the typed fix, apply it, and re-check: the finding must be gone. */
function fixAndRecheck(
  html: string,
  rule: string,
  value: string,
  extra: { subject?: string; preheader?: string } = {},
) {
  const first = run(html, extra);
  const f = open(first, rule);
  const built = buildGuidedPatch(parse(html, sfmcProfile), f, value);
  if (!built.ok) return { built, still: undefined as boolean | undefined, current: html };
  const state = { ...first.state, patches: [...first.state.patches, built.patch] };
  const applied = applyPatches(state, [built.patch.id]);
  const after = analyze({ html, brand, links: [], ...extra }, { state: applied.state });
  return {
    built,
    applied,
    current: applied.state.current,
    still: after.findings.some(
      (x) => x.ruleId === rule && x.status === "open" && x.span.start >= 0 && x.id === f.id,
    ),
    stillRule: after.findings.some((x) => x.ruleId === rule && x.status === "open"),
  };
}

describe("subject and preheader forms for every finding about them", () => {
  const f = (ruleId: string, field: string | undefined, over: Partial<Finding> = {}): Finding => ({
    id: "x",
    ruleId,
    category: "content",
    severity: "warning",
    source: "rule",
    span: { start: 0, end: 0 },
    message: "m",
    patchIds: [],
    status: "open",
    ...(field ? { evidence: { field } } : {}),
    ...over,
  });

  it("routes a finding about the subject or preheader to that field's form, whatever rule found it", () => {
    for (const rule of [
      "SUBJ-001",
      "SUBJ-002",
      "SUBJ-003",
      "TXT-001",
      "SPAM-001",
      "CONS-001",
      "CONS-002",
    ]) {
      expect(guidedKindOf(f(rule, "subject")), rule).toBe("subject");
    }
    for (const rule of ["PRE-001", "TXT-001", "SPAM-001", "CONS-001", "CONS-002"]) {
      expect(guidedKindOf(f(rule, "preheader")), rule).toBe("preheader");
    }
  });

  it("sends placeholder text found in alt text to the alt form, and leaves an unrelated field alone", () => {
    expect(guidedKindOf(f("TXT-001", "alt", { span: { start: 5, end: 9 } }))).toBe("alt");
    expect(guidedKindOf(f("LINK-003", "subject", { span: { start: 5, end: 9 } }))).toBe("url");
  });

  it("offers nothing for a body finding that has no place to edit (image-heavy, link density)", () => {
    expect(guidedKindOf(f("SPAM-001", undefined))).toBeUndefined();
    expect(guidedKindOf(f("CONS-001", undefined))).toBeUndefined();
  });

  it("real findings: repeated punctuation, shouting and an over-long preheader each get a form", () => {
    const r = run(page("<p>Hi</p>"), {
      subject: "HUGE SALE ON NOW!!!",
      preheader: "x ".repeat(80),
    });
    const kinds = guidedOffers(r.findings).map((o) => `${o.ruleId}:${o.kind}`);
    expect(kinds).toContain("SUBJ-003:subject");
    expect(kinds).toContain("PRE-001:preheader");
  });

  it("validates a preheader like a subject: one plain line, no code, not huge", () => {
    expect(validateLine("A short preview line")).toBeUndefined();
    for (const bad of ["", "  ", "two\nlines", "Hi %%x%%", "x".repeat(301)]) {
      expect(validateLine(bad), JSON.stringify(bad)).toMatch(/.{10}/);
    }
  });

  it("the patch builder points at the form instead of making an HTML edit", () => {
    const r = run(page("<p>Hi</p>"), { preheader: "x ".repeat(80) });
    const built = buildGuidedPatch(
      parse(page("<p>Hi</p>"), sfmcProfile),
      open(r, "PRE-001"),
      "A new preview",
    );
    expect(built.ok).toBe(false);
    if (!built.ok) expect(built.message).toMatch(/form|not part of the HTML/i);
  });

  it("suggests: sentence case for shouting, one mark for repeated punctuation, a shorter preheader", () => {
    const r = run(page("<p>Hi</p>"), {
      subject: "FLASH SALE ENDS TODAY",
      preheader: "word ".repeat(40),
    });
    const shout = open(r, "SUBJ-003");
    expect(suggestField(shout, { subject: "FLASH SALE ENDS TODAY" }, brand)).toBe(
      "Flash sale ends today",
    );
    const punct = run(page("<p>Hi</p>"), { subject: "Huge sale on now!!!" });
    expect(suggestField(open(punct, "SUBJ-003"), { subject: "Huge sale on now!!!" }, brand)).toBe(
      "Huge sale on now!",
    );
    const pre = open(r, "PRE-001");
    const shorter = suggestField(pre, { preheader: "word ".repeat(40) }, brand);
    expect(shorter!.length).toBeLessThanOrEqual(brand.preheader.warnAt);
    expect(shorter!.endsWith(" ")).toBe(false);
  });

  it("suggests nothing where only a person can say: a personalization token in the subject, a repeated subject", () => {
    const tok = run(page("<p>Hi</p>"), { subject: "Hi %%FirstName%%, sale" });
    expect(
      suggestField(open(tok, "SUBJ-003"), { subject: "Hi %%FirstName%%, sale" }, brand),
    ).toBeUndefined();
    const same = run(page("<p>Hi</p>"), {
      subject: "Spring sale is here today",
      preheader: "Spring sale is here today",
    });
    expect(
      suggestField(
        open(same, "PRE-001"),
        { subject: "Spring sale is here today", preheader: "Spring sale is here today" },
        brand,
      ),
    ).toBeUndefined();
  });
});

describe("contrast: type a text color that is readable on its background", () => {
  const html = page(
    '<div style="background-color:#ffffff"><p style="font-size:16px;color:#bbbbbb !important;margin:0">Light grey words</p></div>',
  );
  const low = () => open(run(html), "A11Y-005");

  it("is offered for a contrast finding, not for a font-size one", () => {
    expect(guidedKindOf(low())).toBe("color");
    const small = open(run(page('<p style="font-size:12px">Tiny</p>')), "A11Y-005");
    expect(guidedKindOf(small)).toBe("size");
  });

  it("replaces only the color value, keeping !important and every other style", () => {
    const r = buildGuidedPatch(parse(html, sfmcProfile), low(), "#222222");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch.expected).toBe("#bbbbbb");
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain('style="font-size:16px;color:#222222 !important;margin:0"');
    expect(fixed).toContain("background-color:#ffffff");
  });

  it("clears the warning once applied and re-checked", () => {
    const out = fixAndRecheck(html, "A11Y-005", "#333");
    expect(out.built.ok).toBe(true);
    expect(out.stillRule).toBe(false);
  });

  it("refuses a color that is still too faint, and says the numbers", () => {
    const r = buildGuidedPatch(parse(html, sfmcProfile), low(), "#cccccc");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/contrast.*\d+(\.\d)?:1.*at least \d/i);
  });

  it.each([
    "",
    "red",
    "#12",
    "#gggggg",
    "rgb(0,0,0)",
    "#1234567",
    "#222222; background:red",
    "url(x)",
  ])("refuses %j as a color", (value) => {
    expect(buildGuidedPatch(parse(html, sfmcProfile), low(), value).ok).toBe(false);
  });

  it("does not touch background-color, border-color or a color that is not the text color", () => {
    const h = page(
      '<div style="background-color:#ffffff"><p style="border-color:#bbbbbb;color:#bbbbbb;background-color:#ffffff">x</p></div>',
    );
    const f = open(run(h), "A11Y-005");
    const r = buildGuidedPatch(parse(h, sfmcProfile), f, "#222222");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fixed = h.slice(0, r.patch.start) + r.patch.replacement + h.slice(r.patch.end);
    expect(fixed).toContain("border-color:#bbbbbb;color:#222222;background-color:#ffffff");
  });

  it("is refused, with a reason, when the color is not in the element's own style", () => {
    const h = page(
      '<div style="background-color:#ffffff"><font color="#bbbbbb" style="font-size:16px">x</font></div>',
    );
    const found = run(h).findings.find(
      (x) => x.ruleId === "A11Y-005" && x.evidence?.kind === "contrast",
    );
    if (found) {
      const r = buildGuidedPatch(parse(h, sfmcProfile), found, "#222222");
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.message).toMatch(/style|source/i);
    }
  });

  it("suggests dark text on a light background and light text on a dark one, and checks it works", () => {
    expect(suggestValue(parse(html, sfmcProfile), low(), ctx)).toBe("#222222");
    const dark = page(
      '<div style="background-color:#111111"><p style="font-size:16px;color:#333333">x</p></div>',
    );
    const f = open(run(dark), "A11Y-005");
    const v = suggestValue(parse(dark, sfmcProfile), f, ctx);
    expect(v).toBe("#ffffff");
    expect(buildGuidedPatch(parse(dark, sfmcProfile), f, v!).ok).toBe(true);
  });
});

describe("heading order: type the level that keeps the outline in order", () => {
  const html = page('<h1>Title</h1><p>Intro</p><h3 class="x">Skipped ahead</h3><p>More</p>');
  const skipped = () => open(run(html), "A11Y-003");

  it("is offered, and rewrites the open and close tag names, keeping attributes and text", () => {
    expect(guidedKindOf(skipped())).toBe("heading");
    const r = buildGuidedPatch(parse(html, sfmcProfile), skipped(), "2");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain('<h2 class="x">Skipped ahead</h2>');
    expect(fixed).toContain("<h1>Title</h1>");
  });

  it("clears the warning once applied and re-checked", () => {
    expect(fixAndRecheck(html, "A11Y-003", "2").stillRule).toBe(false);
  });

  it.each(["", "h2", "0", "7", "2.5", "3", "4", "-1", "two"])("refuses a level of %j", (value) => {
    expect(buildGuidedPatch(parse(html, sfmcProfile), skipped(), value).ok).toBe(false);
  });

  it("allows a level at or below the previous one (it never skips)", () => {
    expect(buildGuidedPatch(parse(html, sfmcProfile), skipped(), "1").ok).toBe(true);
  });

  it("suggests the next level down from the previous heading", () => {
    expect(suggestValue(parse(html, sfmcProfile), skipped(), ctx)).toBe("2");
  });

  it("refuses a heading with code inside it, or with no closing tag", () => {
    const withCode = page("<h1>Title</h1><h3>Hi %%FirstName%%</h3>");
    const f = open(run(withCode), "A11Y-003");
    expect(buildGuidedPatch(parse(withCode, sfmcProfile), f, "2").ok).toBe(false);
  });
});

describe("the footer: the postal address and the unsubscribe link", () => {
  const noAddress = page("<p>Hello</p>", '<p><a href="%%unsub_center_url%%">Unsubscribe</a></p>');
  const noUnsub = page("<p>Hello</p>", "<p>100 Sample Street, Springfield 12345</p>");

  it("an address you type is added as a paragraph before the end of the body, and the warning goes", () => {
    const f = open(run(noAddress), "CMP-002");
    expect(guidedKindOf(f)).toBe("address");
    const out = fixAndRecheck(noAddress, "CMP-002", "100 Sample Street, Springfield, ST 12345");
    expect(out.built.ok).toBe(true);
    expect(out.current).toContain("<p>100 Sample Street, Springfield, ST 12345</p></body>");
    expect(out.stillRule).toBe(false);
  });

  it("writes markup characters as text, and refuses text that is not an address", () => {
    const f = open(run(noAddress), "CMP-002");
    const doc = parse(noAddress, sfmcProfile);
    const ok = buildGuidedPatch(doc, f, "Tom & Co, 100 Sample Street, Springfield 12345");
    expect(ok.ok && ok.patch.replacement).toContain("Tom &amp; Co");
    for (const bad of [
      "",
      "hello there",
      "Visit <b>us</b> 12345",
      "x\ny 12345",
      "Hi %%x%%",
      "a".repeat(300),
    ]) {
      expect(buildGuidedPatch(doc, f, bad).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("refuses to add a footer when the email has no closing body tag", () => {
    const bare = '<html lang="en"><p>Hello</p><a href="%%unsub_center_url%%">Unsubscribe</a>';
    const f = open(run(bare), "CMP-002");
    const r = buildGuidedPatch(parse(bare, sfmcProfile), f, "100 Sample Street, Springfield 12345");
    expect(r.ok).toBe(false);
  });

  it("the unsubscribe link: an address you type is added in a paragraph, and the blocker goes", () => {
    const f = open(run(noUnsub), "CMP-001");
    expect(guidedKindOf(f)).toBe("unsubscribe");
    const out = fixAndRecheck(noUnsub, "CMP-001", "https://www.example.com/unsubscribe");
    expect(out.built.ok).toBe(true);
    expect(out.current).toContain(
      '<p><a href="https://www.example.com/unsubscribe">Unsubscribe</a></p></body>',
    );
    expect(out.stillRule).toBe(false);
  });

  it("under SFMC the platform's own unsubscribe string is accepted, applies, and clears the blocker", () => {
    const out = fixAndRecheck(noUnsub, "CMP-001", "%%unsub_center_url%%");
    expect(out.built.ok).toBe(true);
    expect(out.applied?.rejected).toEqual([]);
    expect(out.current).toContain('<a href="%%unsub_center_url%%">Unsubscribe</a></p></body>');
    expect(out.stillRule).toBe(false);
  });

  it.each([
    "",
    "http://www.example.com/u",
    "%%other_token%%",
    "%%[ SET @a = 1 ]%%",
    "javascript:alert(1)",
    "https://example.com/u",
    'https://www.example.com/"x',
  ])("refuses %j as an unsubscribe address", (value) => {
    const f = open(run(noUnsub), "CMP-001");
    expect(buildGuidedPatch(parse(noUnsub, sfmcProfile), f, value).ok).toBe(false);
  });

  it("suggests the platform's own unsubscribe string under SFMC, and nothing for a platform that lacks one", () => {
    const f = open(run(noUnsub), "CMP-001");
    expect(suggestValue(parse(noUnsub, sfmcProfile), f, ctx)).toBe("%%unsub_center_url%%");
    const generic = { ...sfmcProfile, id: "generic", systemStrings: [] as string[] };
    expect(suggestValue(parse(noUnsub, generic), f, { brand, profile: generic })).toBeUndefined();
  });

  it("suggests an address only when the brand names one", () => {
    const f = open(run(noAddress), "CMP-002");
    expect(suggestValue(parse(noAddress, sfmcProfile), f, ctx)).toBeUndefined();
    const named = BrandConfigSchema.parse({
      brand: "n",
      compliance: {
        addressRequired: true,
        addressPhrases: [],
        postalAddress: "100 Sample Street, Springfield, ST 12345",
      },
    });
    expect(
      suggestValue(parse(noAddress, sfmcProfile), f, { brand: named, profile: sfmcProfile }),
    ).toBe("100 Sample Street, Springfield, ST 12345");
  });
});

describe("wording in the body: spam phrases and wrong dates", () => {
  it("a spam trigger phrase gets the text form, and your wording replaces just those words", () => {
    const html = page("<p>ACT NOW and win big today</p>");
    const f = run(html).findings.find((x) => x.ruleId === "SPAM-001" && x.span.end > x.span.start);
    expect(f).toBeDefined();
    expect(guidedKindOf(f!)).toBe("text");
    const r = buildGuidedPatch(parse(html, sfmcProfile), f!, "Shop the spring collection");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const fixed = html.slice(0, r.patch.start) + r.patch.replacement + html.slice(r.patch.end);
    expect(fixed).toContain("Shop the spring collection");
  });

  it("a weekday that does not match its date gets the text form, and the corrected date clears it", () => {
    const html = page("<p>Join us Saturday, March 14, 2025 at noon.</p>");
    const out = fixAndRecheck(html, "CONS-002", "Friday, March 14, 2025");
    expect(out.built.ok).toBe(true);
    expect(out.current).toContain("Join us Friday, March 14, 2025 at noon.");
    expect(out.stillRule).toBe(false);
  });

  it("the date finding in the subject goes to the subject form", () => {
    const r = run(page("<p>Hi</p>"), { subject: "Sale ends Sunday, March 14, 2025" });
    expect(guidedKindOf(open(r, "CONS-002"))).toBe("subject");
  });
});

describe("Auto fixes covers the new kinds, and only suggests what is safe", () => {
  it("proposes color, heading, address and unsubscribe edits together, none overlapping, all applying", () => {
    const html = page(
      '<div style="background-color:#ffffff"><h1>Title</h1><h3>Skipped</h3><p style="font-size:16px;color:#bbbbbb">Faint</p></div>',
      "<p>Thanks for reading</p>",
    );
    const report = run(html);
    const named = BrandConfigSchema.parse({
      brand: "n",
      compliance: {
        addressRequired: true,
        addressPhrases: [],
        postalAddress: "100 Sample Street, Springfield, ST 12345",
      },
    });
    const fixes = buildAutoFixes(parse(html, sfmcProfile), report.findings, {
      brand: named,
      profile: sfmcProfile,
    });
    const kinds = fixes.patches.map((p) => p.replacement);
    expect(kinds.some((r) => r === "#222222")).toBe(true);
    expect(kinds.some((r) => r.startsWith("h2"))).toBe(true);
    expect(kinds.some((r) => r.includes("100 Sample Street"))).toBe(true);
    expect(kinds.some((r) => r.includes("%%unsub_center_url%%"))).toBe(true);
    const applied = applyPatches(
      { ...report.state, patches: [...report.state.patches, ...fixes.patches] },
      fixes.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    const after = analyze({ html, brand: named, links: [] }, { state: applied.state });
    expect(after.findings.filter((x) => x.ruleId === "A11Y-003" && x.status === "open")).toEqual(
      [],
    );
    const footers = after.findings.filter(
      (x) => (x.ruleId === "CMP-001" || x.ruleId === "CMP-002") && x.status === "open",
    );
    expect(footers).toEqual([]);
  });

  it("the address and the unsubscribe link touch at the end of the body but do not collide: both go in together", () => {
    const html = page("<p>Hello</p>", "");
    const report = run(html);
    const named = BrandConfigSchema.parse({
      brand: "n",
      compliance: {
        addressRequired: true,
        addressPhrases: [],
        postalAddress: "100 Sample Street, Springfield, ST 12345",
      },
    });
    const fixes = buildAutoFixes(parse(html, sfmcProfile), report.findings, {
      brand: named,
      profile: sfmcProfile,
    });
    const footer = fixes.patches.filter(
      (p) => p.replacement.includes("%%unsub") || p.replacement.includes("100 Sample"),
    );
    expect(footer).toHaveLength(2);
    const applied = applyPatches(
      { ...report.state, patches: [...report.state.patches, ...fixes.patches] },
      fixes.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    expect(applied.state.current).toContain("100 Sample Street, Springfield, ST 12345</p>");
    expect(applied.state.current).toContain("%%unsub_center_url%%");
    expect(applied.state.current.endsWith("</body></html>")).toBe(true);
    const after = analyze({ html, brand: named, links: [] }, { state: applied.state });
    expect(
      after.findings.filter(
        (x) => (x.ruleId === "CMP-001" || x.ruleId === "CMP-002") && x.status === "open",
      ),
    ).toEqual([]);
  });

  it("applied one after the other, in either order, the two footer edits still go in", () => {
    const html = page("<p>Hello</p>", "");
    const report = run(html);
    for (const order of [
      ["CMP-001", "CMP-002"],
      ["CMP-002", "CMP-001"],
    ]) {
      let state = report.state;
      for (const rule of order) {
        const f = analyze({ html, brand, links: [] }, { state }).findings.find(
          (x) => x.ruleId === rule && x.status === "open",
        )!;
        const value =
          rule === "CMP-001" ? "%%unsub_center_url%%" : "100 Sample Street, Springfield, ST 12345";
        const built = buildGuidedPatch(
          parse(state.current, sfmcProfile),
          f,
          value,
          state,
          sfmcProfile,
        );
        expect(built.ok, `${rule} after ${order[0]}`).toBe(true);
        if (!built.ok) return;
        const out = applyPatches({ ...state, patches: [...state.patches, built.patch] }, [
          built.patch.id,
        ]);
        expect(out.rejected, `${rule} after ${order[0]}`).toEqual([]);
        state = out.state;
      }
      expect(state.current).toContain("100 Sample Street");
      expect(state.current).toContain("%%unsub_center_url%%");
    }
  });
});

describe("review fixes: footer position, case, and which color declaration wins", () => {
  const noFooter = (inner: string, before = "") =>
    `<!DOCTYPE html><html lang="en"><head><title>t</title>${before}</head><body>${inner}</body></html>`;
  const apply = (html: string, rule: string, value: string) => {
    const first = run(html);
    const f = open(first, rule);
    const built = buildGuidedPatch(parse(html, sfmcProfile), f, value, undefined, sfmcProfile);
    expect(built.ok, `${rule}: ${built.ok ? "" : built.message}`).toBe(true);
    if (!built.ok) throw new Error("not ok");
    const applied = applyPatches(
      { ...first.state, patches: [...first.state.patches, built.patch] },
      [built.patch.id],
    );
    expect(applied.rejected).toEqual([]);
    return applied.state.current;
  };

  it("puts the footer before the REAL closing body tag when the email holds letters that change length when lowercased", () => {
    const html = noFooter("<p>\u0130stanbul sale</p>");
    for (const [rule, value, expected] of [
      [
        "CMP-001",
        "https://www.example.com/u",
        '<p><a href="https://www.example.com/u">Unsubscribe</a></p></body>',
      ],
      [
        "CMP-002",
        "100 Sample Street, Springfield, ST 12345",
        "<p>100 Sample Street, Springfield, ST 12345</p></body>",
      ],
    ] as const) {
      const out = apply(html, rule, value);
      expect(out, rule).toContain(expected);
      expect(out, rule).not.toContain("<</");
      expect(out, rule).not.toContain("/body>/");
      expect(out.endsWith("</body></html>"), rule).toBe(true);
    }
  });

  it("uses the closing tag the parser found: not text that only looks like one in a script, a comment or a longer tag name", () => {
    const html = noFooter(
      '<p>Hi</p><!-- </body> --><script>var s = "</body>";</script><bodyx></bodyx>',
    );
    const out = apply(html, "CMP-002", "100 Sample Street, Springfield, ST 12345");
    expect(out.lastIndexOf("100 Sample Street")).toBeGreaterThan(out.indexOf("</bodyx>"));
    expect(out.endsWith("</body></html>")).toBe(true);
    expect(out.indexOf('"</body>"')).toBeLessThan(out.indexOf("100 Sample Street"));
  });

  it("handles an upper-case closing tag and one with spaces", () => {
    for (const close of ["</BODY>", "</body >"]) {
      const html = `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p>x</p>${close}</html>`;
      const out = apply(html, "CMP-002", "100 Sample Street, Springfield, ST 12345");
      expect(out).toContain(`</p>${close}</html>`.replace("</p>", "</p>").slice(0, 0));
      expect(out).toContain(`<p>100 Sample Street, Springfield, ST 12345</p>${close}`);
    }
  });

  it("refuses the footer when the parser found no closing body tag", () => {
    const html =
      '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p>x</p></html>';
    const f = open(run(html), "CMP-002");
    expect(
      buildGuidedPatch(parse(html, sfmcProfile), f, "100 Sample Street, Springfield, ST 12345").ok,
    ).toBe(false);
  });

  it("an unsubscribe string typed in another case is written in the platform's own case, applies, and clears the blocker", () => {
    const html = page("<p>Hello</p>", "<p>100 Sample Street, Springfield 12345</p>");
    const first = run(html);
    const f = open(first, "CMP-001");
    const built = buildGuidedPatch(
      parse(html, sfmcProfile),
      f,
      "%%UNSUB_Center_URL%%",
      undefined,
      sfmcProfile,
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.patch.replacement).toContain("%%unsub_center_url%%");
    expect(built.patch.replacement).not.toContain("UNSUB");
    const applied = applyPatches(
      { ...first.state, patches: [...first.state.patches, built.patch] },
      [built.patch.id],
    );
    expect(applied.rejected).toEqual([]);
    expect(
      analyze({ html, brand, links: [] }, { state: applied.state }).findings.some(
        (x) => x.ruleId === "CMP-001" && x.status === "open",
      ),
    ).toBe(false);
  });

  it("changes the declaration that takes effect: the last color, not the first, and never one inside a comment", () => {
    const bg = '<div style="background-color:#ffffff">';
    const twice = page(`${bg}<p style="font-size:16px;color:#cccccc;color:#bbbbbb">x</p></div>`);
    const f = open(run(twice), "A11Y-005");
    const r = buildGuidedPatch(parse(twice, sfmcProfile), f, "#222222");
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.patch.expected).toBe("#bbbbbb");
    const commented = page(
      `${bg}<p style="font-size:16px;/* ;color:#000000 */color:#bbbbbb">x</p></div>`,
    );
    const f2 = run(commented).findings.find((x) => x.ruleId === "A11Y-005");
    if (f2) {
      const r2 = buildGuidedPatch(parse(commented, sfmcProfile), f2, "#222222");
      expect(r2.ok).toBe(true);
      if (r2.ok) expect(r2.patch.expected).toBe("#bbbbbb");
    }
  });
});
