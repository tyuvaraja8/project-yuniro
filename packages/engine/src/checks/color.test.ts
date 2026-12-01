import { describe, expect, it } from "vitest";
import { blend, contrastRatio, parseColor } from "./color.js";

const hex = (c: { r: number; g: number; b: number } | null): string | null =>
  c === null
    ? null
    : `#${[c.r, c.g, c.b].map((n) => Math.round(n).toString(16).padStart(2, "0")).join("")}`;

describe("parseColor", () => {
  it("reads hex in every length, and !important", () => {
    expect(hex(parseColor("#abc"))).toBe("#aabbcc");
    expect(hex(parseColor("#A1B2C3"))).toBe("#a1b2c3");
    expect(hex(parseColor("  #fff !important "))).toBe("#ffffff");
    expect(parseColor("#abcd")).toMatchObject({
      r: 0xaa,
      g: 0xbb,
      b: 0xcc,
      a: expect.closeTo(0xdd / 255, 3),
    });
    expect(parseColor("#11223380")).toMatchObject({
      r: 0x11,
      g: 0x22,
      b: 0x33,
      a: expect.closeTo(128 / 255, 3),
    });
    expect(parseColor("#12")).toBeNull();
    expect(parseColor("#ggg")).toBeNull();
    expect(parseColor("#12345")).toBeNull();
  });

  it("reads rgb() and rgba() in the comma and the space syntax, with alpha and percentages", () => {
    expect(hex(parseColor("rgb(10, 20, 30)"))).toBe("#0a141e");
    expect(hex(parseColor("rgb(10 20 30)"))).toBe("#0a141e");
    expect(parseColor("rgba(0,0,0,0.5)")).toMatchObject({ r: 0, g: 0, b: 0, a: 0.5 });
    expect(parseColor("rgb(0 0 0 / 25%)")).toMatchObject({ a: 0.25 });
    expect(hex(parseColor("rgb(100%, 0%, 50%)"))).toBe("#ff0080");
    expect(parseColor("rgb(256, 0, 0)")).toBeNull();
    expect(parseColor("rgb(1, 2)")).toBeNull();
    expect(parseColor("rgba(1,2,3,1.5)")).toBeNull();
  });

  it("reads hsl() and hsla()", () => {
    expect(hex(parseColor("hsl(0, 100%, 50%)"))).toBe("#ff0000");
    expect(hex(parseColor("hsl(120 100% 25%)"))).toBe("#008000");
    expect(hex(parseColor("hsl(240deg, 100%, 50%)"))).toBe("#0000ff");
    expect(hex(parseColor("hsl(0, 0%, 50%)"))).toBe("#808080");
    expect(parseColor("hsla(0, 100%, 50%, 0.4)")).toMatchObject({ a: 0.4 });
    expect(parseColor("hsl(0, 100%)")).toBeNull();
  });

  it("knows the whole CSS named-color list, not a handful", () => {
    expect(hex(parseColor("rebeccapurple"))).toBe("#663399");
    expect(hex(parseColor("CornflowerBlue"))).toBe("#6495ed");
    expect(hex(parseColor("darkslategray"))).toBe("#2f4f4f");
    expect(hex(parseColor("lightgoldenrodyellow"))).toBe("#fafad2");
    expect(hex(parseColor("whitesmoke"))).toBe("#f5f5f5");
    expect(parseColor("transparent")).toMatchObject({ a: 0 });
    expect(parseColor("notacolor")).toBeNull();
  });

  it("returns null for anything it should not guess at", () => {
    for (const v of [
      "inherit",
      "currentcolor",
      "var(--brand)",
      "%%color%%",
      "",
      "linear-gradient(red, blue)",
    ]) {
      expect(parseColor(v), v).toBeNull();
    }
  });
});

describe("blend and contrastRatio", () => {
  it("composites a translucent color over an opaque one", () => {
    expect(hex(blend({ r: 0, g: 0, b: 0, a: 0.5 }, { r: 255, g: 255, b: 255 }))).toBe("#808080");
    expect(hex(blend({ r: 10, g: 20, b: 30, a: 1 }, { r: 255, g: 255, b: 255 }))).toBe("#0a141e");
    expect(hex(blend({ r: 10, g: 20, b: 30, a: 0 }, { r: 200, g: 100, b: 50 }))).toBe("#c86432");
  });

  it("matches known WCAG ratios", () => {
    const white = { r: 255, g: 255, b: 255 };
    expect(contrastRatio({ r: 0, g: 0, b: 0 }, white)).toBeCloseTo(21, 5);
    expect(contrastRatio(white, white)).toBeCloseTo(1, 5);
    expect(contrastRatio(parseColor("#767676")!, white)).toBeCloseTo(4.54, 2); // the lightest grey that passes
    expect(contrastRatio(parseColor("#777777")!, white)).toBeCloseTo(4.48, 2); // one step lighter fails
    expect(contrastRatio(parseColor("#595959")!, white)).toBeCloseTo(7.0, 1);
    expect(contrastRatio(white, parseColor("#767676")!)).toBeCloseTo(4.54, 2); // order does not matter
  });
});
