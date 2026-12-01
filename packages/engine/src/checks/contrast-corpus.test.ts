import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeForTest, withRule } from "./testing.js";

/**
 * Phase 2 gate: contrast and font size, checked on a corpus of emails with a hand-written oracle.
 * The expected ratios are worked out here with a separate, plain implementation of the WCAG formula,
 * so the check cannot agree with itself by accident.
 */

const dir = new URL("../../../../fixtures/corpus/contrast/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, dir), "utf8");
const oracle = JSON.parse(read("oracle.json")) as Record<
  string,
  {
    findings: Array<{
      contains: string;
      kind: "contrast" | "font-size";
      foreground?: string;
      background?: string;
      required?: number;
      size?: number;
    }>;
  }
>;

// ---- an independent WCAG implementation (hex and rgba only, which is all the corpus uses)
type Color = [number, number, number, number];
function color(v: string): Color {
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) {
    const h = hex[1] as string;
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).concat(1) as Color;
  }
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(v);
  if (!m) throw new Error(`corpus uses a color this test does not read: ${v}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
}
const lin = (c: number): number => {
  const s = c / 255;
  return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};
const lum = (c: Color): number => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
function ratio(fg: string, bg: string): number {
  const b = color(bg);
  const f = color(fg);
  const shown: Color = [0, 1, 2]
    .map((i) => Math.round(f[i]! * f[3] + b[i]! * (1 - f[3])))
    .concat(1) as Color;
  const [hi, lo] = [lum(shown), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe.each(Object.keys(oracle))("contrast corpus: %s", (file) => {
  const html = read(file);
  const found = withRule(analyzeForTest(html).findings, "A11Y-005");
  const expected = oracle[file]!.findings;

  it("raises exactly the findings the oracle lists, no more and no fewer", () => {
    const where = found.map((f) =>
      html.slice(f.span.start, f.span.end).replace(/\s+/g, " ").slice(0, 70),
    );
    expect(found.length, where.join("\n")).toBe(expected.length);
    for (const e of expected) {
      const hit = found.filter(
        (f) =>
          html.slice(f.span.start, f.span.end).includes(e.contains) &&
          (f.evidence as { kind: string }).kind === e.kind,
      );
      expect(hit.length, `${e.kind} at ${e.contains}\n${where.join("\n")}`).toBe(1);
    }
  });

  it("reports ratios that match the independent calculation, each below what was required", () => {
    for (const e of expected.filter((x) => x.kind === "contrast")) {
      const f = found.find((x) => html.slice(x.span.start, x.span.end).includes(e.contains))!;
      const ev = f.evidence as { ratio: number; required: number };
      const truth = ratio(e.foreground!, e.background!);
      expect(ev.required).toBe(e.required);
      expect(Math.abs(ev.ratio - truth)).toBeLessThan(0.02);
      expect(truth).toBeLessThan(e.required!);
    }
    for (const e of expected.filter((x) => x.kind === "font-size")) {
      const f = found.find((x) => html.slice(x.span.start, x.span.end).includes(e.contains))!;
      expect((f.evidence as { size: number }).size).toBeCloseTo(e.size!, 1);
    }
  });

  it("only ever warns, never blocks, and offers no fix", () => {
    for (const f of found) {
      expect(f.severity).toBe("warning");
      expect(f.patchIds).toEqual([]);
    }
  });
});

describe("contrast corpus: the passing and skipped cases really are judged fine", () => {
  it("every passing pair in the oracle email clears its threshold by the independent calculation", () => {
    expect(ratio("#767676", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#949494", "#ffffff")).toBeGreaterThanOrEqual(3);
    expect(ratio("#595959", "#ffffff")).toBeGreaterThanOrEqual(4.5);
    expect(ratio("#777777", "#ffffff")).toBeLessThan(4.5);
    expect(ratio("#959595", "#ffffff")).toBeLessThan(3);
  });

  it("gives the same answer when run again", () => {
    const html = read("contrast-fail.html");
    expect(analyzeForTest(html).findings).toEqual(analyzeForTest(html).findings);
  });
});
