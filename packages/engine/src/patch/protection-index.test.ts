import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { ProtectedRegion } from "../parser/protected.js";
import type { Patch } from "../schema/index.js";
import { violatesProtection } from "./engine.js";

/**
 * violatesProtection decides whether an edit may touch protected code, so it must never be wrong.
 * It was rewritten to answer in logarithmic time (a 2 MB email can hold ~90,000 protected regions);
 * this checks it against the plain definition on random regions and patches.
 */

function reference(p: Patch, regions: readonly ProtectedRegion[]): boolean {
  for (const r of regions) {
    if (p.origin === "rule" && p.start === r.start && p.end === r.end) continue;
    if (p.start === p.end) {
      if (r.start < p.start && p.start < r.end) return true;
    } else if (p.start < r.end && r.start < p.end) {
      return true;
    }
  }
  return false;
}

const region = (start: number, end: number): ProtectedRegion =>
  ({ kind: "token", start, end, closed: true }) as ProtectedRegion;

const patch = (start: number, end: number, origin: "rule" | "llm"): Patch => ({
  id: "p",
  findingId: "f",
  start,
  end,
  expected: "",
  replacement: "x",
  reason: "r",
  risk: "low",
  origin,
  state: "proposed",
});

// regions like the parser makes them: in order, not overlapping, with gaps
const regionsArb = fc
  .array(fc.tuple(fc.integer({ min: 0, max: 6 }), fc.integer({ min: 1, max: 8 })), {
    maxLength: 40,
  })
  .map((steps) => {
    let at = 0;
    return steps.map(([gap, len]) => {
      const r = region(at + gap, at + gap + len);
      at = r.end;
      return r;
    });
  });

describe("violatesProtection matches its definition", () => {
  it("on random ordered regions and patches (rule and AI, empty and non-empty)", () => {
    fc.assert(
      fc.property(
        regionsArb,
        fc.integer({ min: 0, max: 300 }),
        fc.integer({ min: 0, max: 12 }),
        fc.constantFrom("rule" as const, "llm" as const),
        (regions, start, len, origin) => {
          const p = patch(start, start + len, origin);
          expect(violatesProtection(p, regions)).toBe(reference(p, regions));
        },
      ),
      { numRuns: 4000 },
    );
  });

  it("targets an exact region only for a rule fix", () => {
    const regions = [region(10, 20), region(30, 40)];
    expect(violatesProtection(patch(10, 20, "rule"), regions)).toBe(false);
    expect(violatesProtection(patch(10, 20, "llm"), regions)).toBe(true);
    expect(violatesProtection(patch(10, 21, "rule"), regions)).toBe(true);
    expect(violatesProtection(patch(15, 15, "rule"), regions)).toBe(true); // inside a region
    expect(violatesProtection(patch(10, 10, "rule"), regions)).toBe(false); // at its edge
    expect(violatesProtection(patch(20, 30, "rule"), regions)).toBe(false); // the gap between
  });

  it("still answers correctly when the regions are not in order (it falls back to the plain scan)", () => {
    const messy = [region(30, 40), region(10, 20)];
    for (const [s, e] of [
      [12, 14],
      [25, 28],
      [35, 36],
      [0, 5],
    ] as const) {
      const p = patch(s, e, "rule");
      expect(violatesProtection(p, messy)).toBe(reference(p, messy));
    }
  });

  it("is fast with ninety thousand regions", () => {
    const regions = Array.from({ length: 90_000 }, (_, i) => region(i * 10, i * 10 + 5));
    const started = Date.now();
    let hits = 0;
    for (let i = 0; i < 90_000; i++)
      if (violatesProtection(patch(i * 10 + 2, i * 10 + 3, "rule"), regions)) hits += 1;
    expect(hits).toBe(90_000);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
