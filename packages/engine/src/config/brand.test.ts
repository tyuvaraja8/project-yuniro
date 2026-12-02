import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BrandConfigSchema, defaultBrand } from "./brand.js";

const parse = (extra: Record<string, unknown>) =>
  BrandConfigSchema.safeParse({ brand: "t", ...extra });

describe("BrandConfigSchema: defaults and the files that already exist", () => {
  it("accepts the shipped example brand, which predates the Phase 2 fields", () => {
    const raw = JSON.parse(
      readFileSync(
        new URL("../../../../config/brands/example-brand.json", import.meta.url),
        "utf8",
      ),
    );
    expect(BrandConfigSchema.safeParse(raw).success).toBe(true);
  });

  it("fills every Phase 2 setting with the SPEC Appendix B default", () => {
    expect(defaultBrand.accessibility).toEqual({
      minFontPx: 14,
      contrastNormal: 4.5,
      contrastLarge: 3,
    });
    expect(defaultBrand.size).toEqual({ warnKb: 90, clipKb: 102 });
    expect(defaultBrand.spam).toEqual({
      extraPhrases: [],
      allowedPhrases: [],
      imageOnlyWords: 20,
      linkDensity: { minLinks: 10, ratio: 0.25 },
    });
    expect(defaultBrand.content.extraLeftoverPhrases).toEqual([]);
    expect(defaultBrand.compliance.addressPhrases).toEqual([]);
    expect(defaultBrand.rules).toEqual({ disabled: [], downgrade: {} });
  });
});

describe("BrandConfigSchema: thresholds are sane", () => {
  it("rejects values that would make a check meaningless", () => {
    for (const bad of [
      { accessibility: { minFontPx: 2 } },
      { accessibility: { minFontPx: 40 } },
      { accessibility: { contrastNormal: 1 } },
      { accessibility: { contrastLarge: 9 } },
      { size: { warnKb: 0 } },
      { size: { warnKb: 100, clipKb: 90 } },
      { size: { warnKb: 90, clipKb: 90 } },
      { spam: { imageOnlyWords: -1 } },
      { spam: { linkDensity: { minLinks: 0, ratio: 0.25 } } },
      { spam: { linkDensity: { minLinks: 10, ratio: 0 } } },
    ]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("accepts a stricter and a more relaxed set", () => {
    expect(
      parse({
        accessibility: { minFontPx: 16, contrastNormal: 7, contrastLarge: 4.5 },
        size: { warnKb: 60, clipKb: 90 },
      }).success,
    ).toBe(true);
    expect(
      parse({ accessibility: { minFontPx: 12, contrastNormal: 4.5, contrastLarge: 3 } }).success,
    ).toBe(true);
  });

  it("keeps phrase lists plain and bounded", () => {
    expect(
      parse({ spam: { extraPhrases: ["flash sale"], allowedPhrases: ["act now"] } }).success,
    ).toBe(true);
    expect(parse({ spam: { extraPhrases: [""] } }).success).toBe(false);
    expect(parse({ spam: { extraPhrases: ["x".repeat(81)] } }).success).toBe(false);
    expect(
      parse({ spam: { extraPhrases: Array.from({ length: 101 }, (_, i) => `phrase ${i}`) } })
        .success,
    ).toBe(false);
    expect(parse({ content: { extraLeftoverPhrases: ["[client name]"] } }).success).toBe(true);
    expect(
      parse({ compliance: { addressRequired: true, addressPhrases: ["100 Sample Street"] } })
        .success,
    ).toBe(true);
  });
});

describe("BrandConfigSchema: rule controls (disable, or lower the severity; never raise)", () => {
  it("accepts disabling a rule and lowering a severity", () => {
    expect(parse({ rules: { disabled: ["SPAM-001", "A11Y-003"] } }).success).toBe(true);
    expect(
      parse({
        rules: { downgrade: { "SUBJ-002": "warning", "LINK-003": "info", "UTM-001": "info" } },
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown rule id, in either list", () => {
    expect(parse({ rules: { disabled: ["NOPE-001"] } }).success).toBe(false);
    expect(parse({ rules: { downgrade: { "NOPE-001": "info" } } }).success).toBe(false);
  });

  it("never raises a severity: a warning cannot become a warning or a blocker, an info rule cannot be lowered", () => {
    expect(parse({ rules: { downgrade: { "LINK-004": "warning" } } }).success).toBe(false); // already a warning
    expect(parse({ rules: { downgrade: { "SPAM-001": "info" } } }).success).toBe(false); // already info
    expect(parse({ rules: { downgrade: { "LINK-004": "blocker" } } }).success).toBe(false);
  });

  it("locks the unsubscribe check: it cannot be disabled or lowered", () => {
    expect(parse({ rules: { disabled: ["CMP-001"] } }).success).toBe(false);
    expect(parse({ rules: { downgrade: { "CMP-001": "warning" } } }).success).toBe(false);
  });

  it("locks the https://www. link rule: LINK-001 and LINK-002 cannot be disabled or lowered", () => {
    for (const id of ["LINK-001", "LINK-002"]) {
      expect(parse({ rules: { disabled: [id] } }).success, id).toBe(false);
      expect(parse({ rules: { downgrade: { [id]: "info" } } }).success, id).toBe(false);
    }
    expect(parse({ rules: { downgrade: { "LINK-001": "warning" } } }).success).toBe(false);
  });

  it("does not let a rule be both disabled and lowered", () => {
    expect(
      parse({ rules: { disabled: ["SUBJ-002"], downgrade: { "SUBJ-002": "warning" } } }).success,
    ).toBe(false);
  });

  it("explains a rejection in plain words", () => {
    const r = parse({ rules: { disabled: ["CMP-001"] } });
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toMatch(/legal|cannot be switched off|locked/i);
  });
});
