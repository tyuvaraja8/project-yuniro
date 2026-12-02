import { describe, expect, it } from "vitest";
import { defaultBrand } from "../config/brand.js";
import { parse } from "../parser/parse.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import type { Category, Finding, Override, Severity } from "../schema/index.js";
import { addOverride, clearOverride } from "./overrides.js";
import { primaryCta, rankBlockers } from "./rank.js";
import { applyOverrides, computeVerdict } from "./verdict.js";

let n = 0;
function finding(
  ruleId: string,
  severity: Severity,
  category: Category,
  start = 0,
  extra: Partial<Finding> = {},
): Finding {
  n += 1;
  return {
    id: `f${n}`,
    ruleId,
    category,
    severity,
    source: "rule",
    span: { start, end: start + 1 },
    message: "m",
    patchIds: [],
    status: "open",
    ...extra,
  };
}
const ov = (findingId: string, note = "ok"): Override => ({
  findingId,
  note,
  at: "2026-12-01T00:00:00Z",
});

describe("computeVerdict", () => {
  it("is GO with no findings, and with only warnings and info", () => {
    expect(computeVerdict([], []).result).toBe("go");
    const v = computeVerdict(
      [finding("LINK-004", "warning", "link"), finding("LINK-012", "info", "link")],
      [],
    );
    expect(v.result).toBe("go");
    expect(v.openBlockers).toEqual([]);
  });

  it("is NO-GO when any open blocker exists, and lists the blocker ids", () => {
    const b = finding("CMP-001", "blocker", "compliance");
    const v = computeVerdict([finding("LINK-004", "warning", "link"), b], []);
    expect(v.result).toBe("no-go");
    expect(v.openBlockers).toEqual([b.id]);
  });

  it("flips live when a blocker is marked OK, and back when the override is cleared", () => {
    const b = finding("IMG-001", "blocker", "image");
    const overrides = addOverride([], b.id, "Decorative hero, approved", "2026-12-01T00:00:00Z");
    expect(computeVerdict([b], overrides).result).toBe("go");
    expect(computeVerdict([b], clearOverride(overrides, b.id)).result).toBe("no-go");
  });

  it("only clears the blocker that was overridden", () => {
    const a = finding("IMG-001", "blocker", "image");
    const b = finding("CMP-001", "blocker", "compliance");
    const v = computeVerdict([a, b], [ov(a.id)]);
    expect(v.result).toBe("no-go");
    expect(v.openBlockers).toEqual([b.id]);
  });

  it("ignores overrides for findings that no longer exist", () => {
    expect(computeVerdict([finding("IMG-001", "blocker", "image")], [ov("gone")]).result).toBe(
      "no-go",
    );
  });

  it("can never be driven by an LLM finding, even a malformed one claiming blocker severity", () => {
    const llm = finding("LLM-CONSIST", "blocker", "content", 0, {
      source: "llm",
      confidence: "high",
    });
    expect(computeVerdict([llm], []).result).toBe("go");
    expect(computeVerdict([llm], []).openBlockers).toEqual([]);
  });

  it("counts pass, warn and fail per rule within each category, with no numeric score", () => {
    const v = computeVerdict(
      [
        finding("LINK-009", "blocker", "link"),
        finding("LINK-009", "blocker", "link", 5),
        finding("LINK-004", "warning", "link"),
        finding("LINK-012", "info", "link"),
        finding("UTM-003", "info", "utm"),
      ],
      [],
    );
    expect(v).not.toHaveProperty("score");
    // link has 12 rules: LINK-009 fails, LINK-004 warns, LINK-012 (info) passes, the other 9 pass
    expect(v.byCategory.link).toEqual({ pass: 10, warn: 1, fail: 1 });
    expect(v.byCategory.utm).toEqual({ pass: 3, warn: 0, fail: 0 });
    expect(v.byCategory.token).toEqual({ pass: 2, warn: 0, fail: 0 });
  });

  it("treats an overridden finding as passing in the counts", () => {
    const b = finding("IMG-001", "blocker", "image");
    expect(computeVerdict([b], []).byCategory.image).toEqual({ pass: 1, warn: 0, fail: 1 });
    expect(computeVerdict([b], [ov(b.id)]).byCategory.image).toEqual({ pass: 2, warn: 0, fail: 0 });
  });

  it("ignores LLM findings and failed-check notices in the category counts", () => {
    const v = computeVerdict(
      [
        finding("LLM-ALT", "warning", "image", 0, { source: "llm", confidence: "low" }),
        finding("CHECK-FAILED", "info", "content"),
      ],
      [],
    );
    expect(v.byCategory.image).toEqual({ pass: 2, warn: 0, fail: 0 });
    // content holds TXT-001 and, since Phase 3, CONS-001 and CONS-002
    expect(v.byCategory.content).toEqual({ pass: 3, warn: 0, fail: 0 });
  });

  it("is deterministic and does not mutate its inputs", () => {
    const fs = [finding("CMP-001", "blocker", "compliance")];
    const snapshot = JSON.stringify(fs);
    expect(computeVerdict(fs, [])).toEqual(computeVerdict(fs, []));
    expect(JSON.stringify(fs)).toBe(snapshot);
  });
});

describe("applyOverrides", () => {
  it("marks matching findings overridden and leaves the rest open", () => {
    const a = finding("IMG-001", "blocker", "image");
    const b = finding("CMP-001", "blocker", "compliance");
    const out = applyOverrides([a, b], [ov(a.id)]);
    expect(out.map((f) => f.status)).toEqual(["overridden", "open"]);
    expect(a.status).toBe("open"); // input untouched
  });
});

describe("overrides", () => {
  it("requires a non-blank note", () => {
    expect(() => addOverride([], "f", "   ", "t")).toThrow(/note/i);
    expect(() => addOverride([], "f", "", "t")).toThrow(/note/i);
  });

  it("replaces an existing override for the same finding and clears individually", () => {
    let list = addOverride([], "a", "first", "t1");
    list = addOverride(list, "b", "second", "t2");
    list = addOverride(list, "a", "updated", "t3");
    expect(list).toHaveLength(2);
    expect(list.find((o) => o.findingId === "a")).toMatchObject({ note: "updated", at: "t3" });
    expect(clearOverride(list, "a").map((o) => o.findingId)).toEqual(["b"]);
    expect(list).toHaveLength(2); // immutable
  });
});

describe("rankBlockers", () => {
  const html =
    '<html><body><p>Hi %%FirstName%%</p><a href="https://example.com/sale" style="background-color:#c00;padding:12px;border-radius:4px">Shop the sale</a>' +
    '<p>x</p><a href="https://www.example.com/a">One</a><a href="https://www.example.com/b">Two</a><img src="a.png"><img src="b.png"></body></html>';
  const doc = parse(html, sfmcProfile);
  const at = (needle: string) => html.indexOf(needle);

  it("finds the primary CTA: first button-like link, else the largest-font link, else the first link", () => {
    const cta = primaryCta(doc)!;
    expect(html.slice(cta.start, cta.end)).toContain("Shop the sale");

    const byClass = parse(
      '<a href="https://www.example.com/1">plain</a><a class="btn primary" href="https://www.example.com/2">Buy</a>',
      sfmcProfile,
    );
    expect(byClass.html.slice(primaryCta(byClass)!.start, primaryCta(byClass)!.end)).toContain(
      "Buy",
    );

    const bySize = parse(
      '<a href="https://www.example.com/1" style="font-size:14px">small</a><a href="https://www.example.com/2" style="font-size:24px">big</a>',
      sfmcProfile,
    );
    expect(bySize.html.slice(primaryCta(bySize)!.start, primaryCta(bySize)!.end)).toContain("big");

    const first = parse(
      '<a href="https://www.example.com/1">one</a><a href="https://www.example.com/2">two</a>',
      sfmcProfile,
    );
    expect(first.html.slice(primaryCta(first)!.start, primaryCta(first)!.end)).toContain("one");

    expect(primaryCta(parse("<p>no links</p>", sfmcProfile))).toBeNull();
  });

  it("ranks CTA issues first, then tokens near the top, then by occurrence count, then position", () => {
    const cta = finding("LINK-001", "blocker", "link", at("https://example.com/sale"));
    const tok = finding("TOK-001", "blocker", "token", at("%%FirstName%%"));
    const img1 = finding("IMG-001", "blocker", "image", at('<img src="a.png">'));
    const img2 = finding("IMG-001", "blocker", "image", at('<img src="b.png">'));
    const broken = finding("LINK-009", "blocker", "link", at("https://www.example.com/b"));
    const ranked = rankBlockers([broken, img2, tok, img1, cta], doc);
    expect(ranked.map((r) => r.finding.id)).toEqual([cta.id, tok.id, img1.id, img2.id, broken.id]);
    expect(ranked.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5]);
    expect(ranked[0]!.reason).toMatch(/main button|primary/i);
  });

  it("counts a token as near the top by its place among the first text blocks, not by file offset", () => {
    const head = "<style>" + "p{color:#222}".repeat(400) + "</style>";
    const longHtml =
      "<html><head>" +
      head +
      "</head><body><p>Hi %%FirstName%%</p><p>two</p><p>three</p>" +
      "<p>filler</p>".repeat(30) +
      '<a href="https://www.example.com/a">One</a><img src="a.png"><img src="b.png"><img src="c.png"></body></html>';
    const d2 = parse(longHtml, sfmcProfile);
    const tokF = finding("TOK-001", "blocker", "token", longHtml.indexOf("%%FirstName%%"));
    const imgs = ["a.png", "b.png", "c.png"].map((x) =>
      finding("IMG-001", "blocker", "image", longHtml.indexOf(`<img src="${x}">`)),
    );
    const ranked = rankBlockers([...imgs, tokF], d2);
    expect(ranked[0]!.finding.id).toBe(tokF.id);
  });

  it("lists only open blockers: warnings, info, llm findings and overridden ones are left out", () => {
    const b = finding("CMP-001", "blocker", "compliance");
    const w = finding("LINK-004", "warning", "link");
    const o = finding("IMG-001", "blocker", "image", 0, { status: "overridden" });
    expect(rankBlockers([w, o, b], doc).map((r) => r.finding.id)).toEqual([b.id]);
  });

  it("is deterministic regardless of input order", () => {
    const a = finding("LINK-009", "blocker", "link", at("https://www.example.com/a"));
    const b = finding("LINK-009", "blocker", "link", at("https://www.example.com/b"));
    const c = finding("CMP-001", "blocker", "compliance", html.length);
    const one = rankBlockers([a, b, c], doc).map((r) => r.finding.id);
    const two = rankBlockers([c, b, a], doc).map((r) => r.finding.id);
    expect(one).toEqual(two);
  });

  it("works with the default brand and no links in the document", () => {
    const empty = parse("<p>nothing</p>", sfmcProfile);
    const f = finding("CMP-001", "blocker", "compliance", 0);
    expect(rankBlockers([f], empty)).toHaveLength(1);
    void defaultBrand;
  });
});
