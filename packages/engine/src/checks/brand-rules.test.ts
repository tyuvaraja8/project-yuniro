import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { BrandConfigSchema, type BrandConfig } from "../config/brand.js";
import { analyzeForTest, withRule } from "./testing.js";

/**
 * Phase 2 gate: a brand ruleset changes behavior with no code change. Every test below runs the
 * same email twice, once under the default brand and once under a brand file that only changes
 * settings.
 */

const brandWith = (extra: Record<string, unknown>): BrandConfig =>
  BrandConfigSchema.parse({ brand: "t", ...extra });

const FOOTER =
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p>';
const shell = (body: string, footer = FOOTER): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}${footer}</body></html>`;

const run = (html: string, brand?: BrandConfig, extra: { subject?: string } = {}) =>
  analyzeForTest(html, { ...(brand ? { brand } : {}), ...extra });

describe("rule controls", () => {
  it("a disabled rule produces no finding and no fix", () => {
    const html = shell(
      "<p>Hello there, thanks for subscribing to our newsletter today.</p>",
      FOOTER.replace(" | 100 Sample Street, Springfield 12345", ""),
    );
    expect(withRule(run(html).findings, "CMP-002")).toHaveLength(1);
    const off = run(html, brandWith({ rules: { disabled: ["CMP-002"] } }));
    expect(withRule(off.findings, "CMP-002")).toHaveLength(0);

    const noLang = html.replace(' lang="en"', "");
    expect(withRule(run(noLang).findings, "A11Y-001")).toHaveLength(1);
    const quiet = run(noLang, brandWith({ rules: { disabled: ["A11Y-001"] } }));
    expect(withRule(quiet.findings, "A11Y-001")).toHaveLength(0);
    expect(quiet.patches.some((p) => p.findingId.length > 0 && p.reason.includes("language"))).toBe(
      false,
    );
  });

  it("a lowered rule keeps its finding at the lower severity, and the verdict follows", () => {
    const subject = "x".repeat(80);
    const html = shell("<p>Hello there, thanks for subscribing to our newsletter today.</p>");
    expect(withRule(run(html, undefined, { subject }).findings, "SUBJ-002")[0]!.severity).toBe(
      "blocker",
    );
    const lowered = brandWith({ rules: { downgrade: { "SUBJ-002": "warning" } } });
    expect(withRule(run(html, lowered, { subject }).findings, "SUBJ-002")[0]!.severity).toBe(
      "warning",
    );

    const strict = analyze({ html, subject, preheader: "A short preheader." });
    const relaxed = analyze({ html, subject, preheader: "A short preheader.", brand: lowered });
    expect(strict.verdict.result).toBe("no-go");
    expect(relaxed.verdict.openBlockers).not.toContain(
      strict.findings.find((f) => f.ruleId === "SUBJ-002")!.id,
    );
    expect(relaxed.findings.find((f) => f.ruleId === "SUBJ-002")!.severity).toBe("warning");
  });

  it("disabled rules are left out of the category counts, not shown as passes", () => {
    const html = shell("<p>Hello there, thanks for subscribing to our newsletter today.</p>");
    const total = (b?: BrandConfig) => {
      const r = analyze({ html, subject: "Hello", preheader: "World", ...(b ? { brand: b } : {}) });
      return Object.values(r.verdict.byCategory).reduce((n, c) => n + c.pass + c.warn + c.fail, 0);
    };
    const all = total();
    const fewer = total(brandWith({ rules: { disabled: ["A11Y-001", "A11Y-002", "SPAM-001"] } }));
    expect(fewer).toBe(all - 3);
  });
});

describe("accessibility thresholds", () => {
  const small = shell(
    '<p style="font-size:12px">Fine print for the offer terms and conditions.</p>',
  );
  it("minimum font size comes from the brand", () => {
    expect(withRule(run(small).findings, "A11Y-005")).toHaveLength(1);
    expect(
      withRule(run(small, brandWith({ accessibility: { minFontPx: 12 } })).findings, "A11Y-005"),
    ).toHaveLength(0);
    expect(
      withRule(run(small, brandWith({ accessibility: { minFontPx: 16 } })).findings, "A11Y-005"),
    ).toHaveLength(1);
  });

  const grey = shell(
    '<p style="color:#777777;background-color:#ffffff;font-size:16px">Some copy that is grey on white.</p>',
  );
  it("the contrast ratio for normal text comes from the brand (#777 on white is 4.48:1)", () => {
    expect(withRule(run(grey).findings, "A11Y-005")).toHaveLength(1);
    expect(
      withRule(run(grey, brandWith({ accessibility: { contrastNormal: 4 } })).findings, "A11Y-005"),
    ).toHaveLength(0);
    const passing = shell(
      '<p style="color:#666666;background-color:#ffffff;font-size:16px">Some copy.</p>',
    );
    expect(withRule(run(passing).findings, "A11Y-005")).toHaveLength(0);
    expect(
      withRule(
        run(passing, brandWith({ accessibility: { contrastNormal: 7 } })).findings,
        "A11Y-005",
      ),
    ).toHaveLength(1);
  });

  it("the ratio for large text comes from the brand too", () => {
    const large = shell(
      '<p style="color:#888888;background-color:#ffffff;font-size:24px">Big grey headline copy.</p>',
    );
    expect(withRule(run(large).findings, "A11Y-005")).toHaveLength(0);
    expect(
      withRule(
        run(large, brandWith({ accessibility: { contrastLarge: 4.5 } })).findings,
        "A11Y-005",
      ),
    ).toHaveLength(1);
  });
});

describe("size thresholds (Gmail clipping)", () => {
  const sized = (kb: number): string => {
    const base = shell("<p>Hello there, thanks for subscribing to our newsletter today.</p>");
    const pad = kb * 1024 - new TextEncoder().encode(base).length - 8;
    return base.replace("</body>", `<!--${"x".repeat(pad)}--></body>`);
  };
  it("the warning size and the clipping size come from the brand", () => {
    const html = sized(70);
    expect(withRule(run(html).findings, "SPAM-002")).toHaveLength(0);
    const warn = withRule(
      run(html, brandWith({ size: { warnKb: 60, clipKb: 102 } })).findings,
      "SPAM-002",
    );
    expect(warn[0]!.evidence).toMatchObject({ level: "near-limit" });
    const clip = withRule(
      run(html, brandWith({ size: { warnKb: 60, clipKb: 65 } })).findings,
      "SPAM-002",
    );
    expect(clip[0]!.evidence).toMatchObject({ level: "clipped" });
  });
});

describe("spam heuristics are tunable", () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
  const reasons = (html: string, b?: BrandConfig) =>
    withRule(run(html, b).findings, "SPAM-001").map(
      (f) => (f.evidence as { reason: string }).reason,
    );

  it("the image-only word limit comes from the brand", () => {
    const html = shell(
      `<img src="https://www.example.com/a.png" alt="Product" width="600" height="300"><p>${words(25)}</p>`,
    );
    expect(reasons(html)).not.toContain("image-heavy");
    expect(reasons(html, brandWith({ spam: { imageOnlyWords: 40 } }))).toContain("image-heavy");
  });

  it("the link-density limits come from the brand", () => {
    const links = Array.from(
      { length: 6 },
      (_, i) => `<a href="https://www.example.com/p${i}">Item ${i}</a>`,
    ).join(" ");
    const html = shell(`<p>${links}</p>`);
    expect(reasons(html)).not.toContain("link-density");
    expect(
      reasons(html, brandWith({ spam: { linkDensity: { minLinks: 5, ratio: 0.1 } } })),
    ).toContain("link-density");
  });

  it("extra phrases are flagged and allowed phrases are not", () => {
    const html = shell("<p>Flash sale starts now. Act now to save.</p>");
    expect(reasons(html)).toEqual(["trigger-phrase"]); // "act now" only
    const tuned = brandWith({
      spam: { extraPhrases: ["flash sale"], allowedPhrases: ["act now"] },
    });
    const hits = withRule(run(html, tuned).findings, "SPAM-001").map((f) =>
      html.slice(f.span.start, f.span.end).toLowerCase(),
    );
    expect(hits).toEqual(["flash sale"]);
  });
});

describe("copy checks are tunable", () => {
  it("extra leftover phrases come from the brand", () => {
    const html = shell("<p>Dear [client name], your order has shipped and will arrive soon.</p>");
    expect(withRule(run(html).findings, "TXT-001")).toHaveLength(0);
    const hits = withRule(
      run(html, brandWith({ content: { extraLeftoverPhrases: ["[client name]"] } })).findings,
      "TXT-001",
    );
    expect(hits).toHaveLength(1);
    expect(html.slice(hits[0]!.span.start, hits[0]!.span.end)).toBe("[client name]");
  });

  it("the brand's own address text counts as a physical address", () => {
    const html = shell(
      "<p>Hello there, thanks for subscribing.</p>",
      '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | Brightleaf HQ, Building 4</p>',
    );
    expect(withRule(run(html).findings, "CMP-002")).toHaveLength(1);
    expect(
      withRule(
        run(
          html,
          brandWith({ compliance: { addressRequired: true, addressPhrases: ["brightleaf hq"] } }),
        ).findings,
        "CMP-002",
      ),
    ).toHaveLength(0);
  });
});
