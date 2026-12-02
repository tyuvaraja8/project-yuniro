import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { BrandConfigSchema, defaultBrand } from "../config/brand.js";
import {
  defaultFor,
  effectiveSampleRecord,
  isSafeFallback,
  SAMPLE_RECORD,
} from "../config/sample-record.js";
import { applyPatches } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { parse } from "../parser/parse.js";
import { ampscriptFallbackFor } from "./tokens.js";

const FOOT =
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> 100 Sample Street, Springfield 12345</p>';
const page = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}${FOOT}</body></html>`;
const brand = BrandConfigSchema.parse({ brand: "b" });

const tok = (html: string, b = brand) => {
  const r = analyze({ html, brand: b, links: [] });
  return {
    r,
    findings: r.findings.filter((f) => f.ruleId === "TOK-001" && f.status === "open"),
  };
};

describe("the sample record: default values for common fields", () => {
  it("names the usual fields with a sensible stand-in, and never invents data that must be real", () => {
    expect(defaultFor(brand, "FirstName")).toBe("Jake");
    expect(defaultFor(brand, "first_name")).toBe("Jake");
    expect(defaultFor(brand, "Loyalty Tier")).toBe("Gold");
    expect(defaultFor(brand, "City")).toBe("Chicago");
    for (const real of ["OrderId", "Balance", "LastName", "name", "Total", "PromoCode"]) {
      expect(defaultFor(brand, real), real).toBeUndefined();
    }
  });

  it("lets the brand's own values win, matching the name however it is cased or punctuated", () => {
    const own = BrandConfigSchema.parse({
      brand: "b",
      tokenDefaults: { tier: "VIP", First_Name: "friend" },
    });
    expect(defaultFor(own, "Tier")).toBe("VIP");
    expect(defaultFor(own, "firstname")).toBe("friend");
    expect(defaultFor(own, "City")).toBe("Chicago"); // not overridden
  });

  it("ignores a brand value that could break an AMPscript string", () => {
    const bad = BrandConfigSchema.parse({ brand: "b", tokenDefaults: { City: 'say "hi"' } });
    expect(defaultFor(bad, "City")).toBeUndefined();
    for (const v of [
      'a"b',
      "a\\b",
      "a<b",
      "",
      "a".repeat(101),
      "%%x%%",
      "two" + String.fromCharCode(10) + "lines",
    ]) {
      expect(isSafeFallback(v), JSON.stringify(v)).toBe(false);
    }
    expect(isSafeFallback("Chicago")).toBe(true);
  });

  it("lists the record in effect for a brand (what the screen shows), brand values over the built-in ones", () => {
    const own = BrandConfigSchema.parse({
      brand: "b",
      tokenDefaults: { Tier: "VIP", Region: "your region" },
    });
    const rec = effectiveSampleRecord(own);
    expect(rec.find((e) => e.name.toLowerCase() === "tier")?.value).toBe("VIP");
    expect(rec.some((e) => e.name === "Region" && e.value === "your region")).toBe(true);
    expect(rec.find((e) => e.name.toLowerCase() === "firstname")?.value).toBe("Jake");
    expect(
      Object.keys(SAMPLE_RECORD).every((k) => k === k.toLowerCase() && !/[\s_-]/.test(k)),
    ).toBe(true);
    expect(new Set(rec.map((e) => e.name.toLowerCase())).size).toBe(rec.length); // each field once
  });
});

describe("ampscriptFallbackFor: which AMPscript outputs can be wrapped", () => {
  it.each([
    ["v(@tier)", "tier", 'IIF(Empty(@tier), "Gold", @tier)'],
    ["@tier", "tier", 'IIF(Empty(@tier), "Gold", @tier)'],
    [
      'AttributeValue("City")',
      "City",
      'IIF(Empty(AttributeValue("City")), "x", AttributeValue("City"))',
    ],
    [
      "AttributeValue('City')",
      "City",
      "IIF(Empty(AttributeValue('City')), \"x\", AttributeValue('City'))",
    ],
    [
      'Lookup("Members","Tier","Id",@id)',
      "Tier",
      'IIF(Empty(Lookup("Members","Tier","Id",@id)), "x", Lookup("Members","Tier","Id",@id))',
    ],
    ['Field(@row,"City")', "City", 'IIF(Empty(Field(@row,"City")), "x", Field(@row,"City"))'],
  ])("wraps %s", (expr, key, expected) => {
    const w = ampscriptFallbackFor(expr);
    expect(w?.key).toBe(key);
    expect(w?.wrap(expected.includes('"Gold"') ? "Gold" : "x")).toBe(expected);
  });

  it.each([
    "Concat(@a,@b)",
    'FormatDate(Now(),"yyyy")',
    "RedirectTo(@u)",
    "@a + @b",
    "v(@a) v(@b)",
    "",
    "AttributeValue(@x)",
  ])("does not wrap %j", (expr) => {
    expect(ampscriptFallbackFor(expr)).toBeUndefined();
  });
});

describe("TOK-001 gets an automatic fix whenever a default is known", () => {
  it("a plain personalization string uses the sample record, with no brand setup", () => {
    const { r, findings } = tok(page("<p>Hi %%FirstName%%, welcome</p>"));
    expect(findings).toHaveLength(1);
    expect(r.patches).toHaveLength(1);
    expect(r.patches[0]!.replacement).toBe(
      '%%=IIF(Empty(AttributeValue("FirstName")), "Jake", AttributeValue("FirstName"))=%%',
    );
  });

  it("an AMPscript variable output is wrapped (the case in the demo: @tier)", () => {
    const html = page(
      '%%[ SET @tier = AttributeValue("LoyaltyTier") ]%%<p>You are %%=v(@tier)=%%</p>',
    );
    const { r, findings } = tok(html);
    expect(findings).toHaveLength(1);
    const fix = r.patches.find((p) => p.findingId === findings[0]!.id)!;
    expect(fix.replacement).toBe('%%=IIF(Empty(@tier), "Gold", @tier)=%%');
    const applied = applyPatches(r.state, [fix.id]);
    expect(applied.rejected).toEqual([]);
    expect(applied.state.current).toContain(
      '<p>You are %%=IIF(Empty(@tier), "Gold", @tier)=%%</p>',
    );
    expect(
      analyze({ html, brand, links: [] }, { state: applied.state }).findings.some(
        (f) => f.ruleId === "TOK-001" && f.status === "open",
      ),
    ).toBe(false);
  });

  it("a direct data lookup is wrapped too", () => {
    const html = page('<p>In %%=AttributeValue("City")=%%</p>');
    const { r } = tok(html);
    expect(r.patches[0]?.replacement).toBe(
      '%%=IIF(Empty(AttributeValue("City")), "Chicago", AttributeValue("City"))=%%',
    );
    const html2 = page('<p>Tier %%=Lookup("Members","Tier","Id",@id)=%%</p>');
    expect(tok(html2).r.patches[0]?.replacement).toBe(
      '%%=IIF(Empty(Lookup("Members","Tier","Id",@id)), "Gold", Lookup("Members","Tier","Id",@id))=%%',
    );
  });

  it("the brand's own value is used instead of the built-in one", () => {
    // a variable is keyed by the data it was set from (LoyaltyTier), not by its own name
    const own = BrandConfigSchema.parse({ brand: "b", tokenDefaults: { LoyaltyTier: "VIP" } });
    const html = page('%%[ SET @tier = AttributeValue("LoyaltyTier") ]%%<p>%%=v(@tier)=%%</p>');
    expect(tok(html, own).r.patches[0]?.replacement).toBe('%%=IIF(Empty(@tier), "VIP", @tier)=%%');
  });

  it("a field with no sensible stand-in gets no automatic fix, and the finding stays for a person", () => {
    const html = page(
      '%%[ SET @orderId = AttributeValue("OrderId") ]%%<p>Order %%=v(@orderId)=%%</p>',
    );
    const { r, findings } = tok(html);
    expect(findings).toHaveLength(1);
    expect(r.patches).toEqual([]);
    expect(tok(page("<p>Hi %%PromoCode%%</p>")).r.patches).toEqual([]);
  });

  it("code the engine cannot read as a single value is reported but never rewritten", () => {
    const html = page('<p>%%=Concat(AttributeValue("City"), "x")=%%</p>');
    expect(tok(html).r.patches).toEqual([]);
  });

  it("the replacement is only ever the output itself, so nothing else in the email moves", () => {
    const html = page(
      '%%[ SET @tier = AttributeValue("LoyaltyTier") ]%%<p>a %%=v(@tier)=%% b %%FirstName%% c</p>',
    );
    const { r } = tok(html);
    const applied = applyPatches(
      r.state,
      r.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    expect(applied.state.current).toContain(
      '<p>a %%=IIF(Empty(@tier), "Gold", @tier)=%% b %%=IIF(Empty(AttributeValue("FirstName")), "Jake", AttributeValue("FirstName"))=%% c</p>',
    );
    expect(applied.state.current).toContain("%%unsub_center_url%%");
    expect(parse(applied.state.current, sfmcProfile).regions.length).toBeGreaterThan(0);
  });

  it("the default brand has the same behavior (no setup needed)", () => {
    const html = page("<p>Hi %%FirstName%%</p>");
    expect(analyze({ html, brand: defaultBrand, links: [] }).patches).toHaveLength(1);
  });
});

describe("review fixes: a variable is keyed by its data, and built-in guesses are marked", () => {
  it("a variable named like a field but set from other data gets no guess", () => {
    const html = page(
      '%%[ SET @location = AttributeValue("ShippingAddress") ]%%<p>Ships to %%=v(@location)=%%</p>',
    );
    const { r, findings } = tok(html);
    expect(findings).toHaveLength(1);
    expect(r.patches).toEqual([]);
  });

  it("a variable with no readable assignment gets no automatic fix", () => {
    const { r } = tok(page("<p>You are %%=v(@tier)=%%</p>"));
    expect(r.patches).toEqual([]);
  });

  it("a built-in default is a medium-risk edit; the brand's own is low", () => {
    const html = page("<p>Hi %%FirstName%%</p>");
    expect(tok(html).r.patches[0]?.risk).toBe("medium");
    const own = BrandConfigSchema.parse({ brand: "b", tokenDefaults: { FirstName: "friend" } });
    expect(tok(html, own).r.patches[0]?.risk).toBe("low");
  });

  it("the record on screen shows the value that is actually used", () => {
    const dup = BrandConfigSchema.parse({
      brand: "b",
      tokenDefaults: { First_Name: "friend", firstName: "pal" },
    });
    const shown = effectiveSampleRecord(dup).find((e) => normalizeKey(e.name) === "firstname");
    expect(shown?.value).toBe(defaultFor(dup, "FirstName"));
    const bad = BrandConfigSchema.parse({
      brand: "b",
      tokenDefaults: { City: 'bad"', city: "town" },
    });
    expect(defaultFor(bad, "City")).toBeUndefined();
    expect(effectiveSampleRecord(bad).some((e) => normalizeKey(e.name) === "city")).toBe(false);
  });

  it("rejects invisible characters, quotes that could end an attribute, and ampersands", () => {
    for (const v of [
      "a" + String.fromCharCode(0x200b),
      "it's",
      "Q&A",
      "a" + String.fromCharCode(0x202e),
    ]) {
      expect(isSafeFallback(v), JSON.stringify(v)).toBe(false);
    }
  });
});

const normalizeKey = (s: string): string => s.toLowerCase().replace(/[\s_-]/g, "");

describe("a field the record does not list gets a default made from its own name", () => {
  it("builds 'your ...' from the words of the name", () => {
    expect(defaultFor(brand, "Nickname")).toBe("your nickname");
    expect(defaultFor(brand, "FavoriteTeam")).toBe("your favorite team");
    expect(defaultFor(brand, "preferred_store_hours")).toBe("your preferred store hours");
  });

  it("makes nothing for data that must be real, however the name is written", () => {
    for (const name of [
      "OrderId",
      "order_number",
      "AccountBalance",
      "PromoCode",
      "LastName",
      "name",
      "RenewalDate",
      "TrackingUrl",
      "PointsTotal",
      "ShippingAddress",
    ]) {
      expect(defaultFor(brand, name), name).toBeUndefined();
    }
  });

  it("makes nothing for a name with odd characters or an overlong result", () => {
    expect(defaultFor(brand, "a.b")).toBeUndefined();
    expect(defaultFor(brand, "x".repeat(120))).toBeUndefined();
  });

  it("is applied automatically, and marked as a medium-risk stand-in", () => {
    const { r } = tok(page("<p>Hi %%Nickname%%</p>"));
    expect(r.patches[0]?.replacement).toBe(
      '%%=IIF(Empty(AttributeValue("Nickname")), "your nickname", AttributeValue("Nickname"))=%%',
    );
    expect(r.patches[0]?.risk).toBe("medium");
  });
});
