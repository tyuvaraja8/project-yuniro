import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { findProtectedRegions } from "../parser/protected.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import {
  applyPatches,
  createPatchState,
  currentToOriginal,
  makePatch,
  originalToCurrent,
} from "./engine.js";

const pieces = [
  "%%FirstName%%",
  "%%unsub_center_url%%",
  '%%=IIF(Empty(@a),"x",@a)=%%',
  "%%[ SET @a = 1 ]%%",
  "<!--[if mso]><p>x %%T%%</p><![endif]-->",
  "<!--[if !mso]><!-->",
  "<!--<![endif]-->",
  "%%[ unclosed",
  "%%=unclosed",
  "<p>",
  "</p>",
  '<a href="https://example.com/a">',
  " ",
  "abc",
  "\n",
  "😀é",
];
const htmlArb = fc
  .array(fc.constantFrom(...pieces), { minLength: 1, maxLength: 14 })
  .map((a) => a.join(""));
const replacements = ["", "zz", "%%", "<b>", "%%[ ", "😀", "a much longer replacement string"];

const scenario = htmlArb.chain((html) =>
  fc.record({
    html: fc.constant(html),
    edits: fc.array(
      fc
        .tuple(
          fc.integer({ min: 0, max: html.length }),
          fc.integer({ min: 0, max: html.length }),
          fc.constantFrom(...replacements),
        )
        .map(([a, b, r]) => ({ start: Math.min(a, b), end: Math.max(a, b), replacement: r })),
      { maxLength: 9 },
    ),
    batches: fc.integer({ min: 1, max: 3 }),
  }),
);

function build(html: string, edits: Array<{ start: number; end: number; replacement: string }>) {
  const regions = findProtectedRegions(html, sfmcProfile);
  const patches = edits.map((e, i) =>
    makePatch(html, {
      id: `p${i}`,
      findingId: `f${i}`,
      ...e,
      reason: "prop",
      risk: "low",
      origin: "rule",
    }),
  );
  // Also target every region exactly, alternating rule and llm origin, so the exact-region
  // exemption is exercised by the generator and not only by hand-written tests.
  regions.forEach((r, i) =>
    patches.push(
      makePatch(html, {
        id: `r${i}`,
        findingId: `fr${i}`,
        start: r.start,
        end: r.end,
        replacement: replacements[i % replacements.length] as string,
        reason: "exact",
        risk: "low",
        origin: i % 2 === 0 ? "rule" : "llm",
      }),
    ),
  );
  return createPatchState(html, regions, patches);
}

describe("patch engine properties (random patch sequences)", () => {
  it("never changes a protected region unless a patch targets exactly that region", () => {
    fc.assert(
      fc.property(scenario, ({ html, edits, batches }) => {
        let state = build(html, edits);
        const ids = state.patches.map((p) => p.id);
        const size = Math.ceil(ids.length / batches) || 1;
        for (let i = 0; i < ids.length; i += size) {
          state = applyPatches(state, ids.slice(i, i + size)).state;
        }
        for (const r of state.regions) {
          const targeted = state.applied.some((p) => p.start === r.start && p.end === r.end);
          if (targeted) continue;
          const s = originalToCurrent(state, r.start);
          const e = originalToCurrent(state, r.end, "end");
          expect(s).not.toBeNull();
          expect(e).not.toBeNull();
          expect(state.current.slice(s as number, e as number)).toBe(html.slice(r.start, r.end));
        }
      }),
      { numRuns: 500 },
    );
  });

  it("keeps offsets valid: lengths add up and original/current maps round-trip", () => {
    fc.assert(
      fc.property(scenario, ({ html, edits }) => {
        const state0 = build(html, edits);
        const { state } = applyPatches(
          state0,
          state0.patches.map((p) => p.id),
        );
        const delta = state.applied.reduce(
          (n, p) => n + p.replacement.length - (p.end - p.start),
          0,
        );
        expect(state.current.length).toBe(html.length + delta);
        let last = -1;
        for (let x = 0; x <= html.length; x++) {
          const c = originalToCurrent(state, x);
          if (c === null) continue;
          expect(c).toBeGreaterThanOrEqual(last); // the map never goes backwards
          last = c;
          expect(c).toBeLessThanOrEqual(state.current.length);
          const touched = state.applied.some((p) => p.start <= x && x <= p.end);
          if (!touched) expect(currentToOriginal(state, c)).toBe(x);
        }
      }),
      { numRuns: 300 },
    );
  });

  it("never applies two overlapping patches, and every applied patch passes protection", () => {
    fc.assert(
      fc.property(scenario, ({ html, edits }) => {
        const state0 = build(html, edits);
        const { state } = applyPatches(
          state0,
          state0.patches.map((p) => p.id),
        );
        const a = state.applied;
        for (let i = 0; i < a.length; i++) {
          for (let j = i + 1; j < a.length; j++) {
            const p = a[i]!;
            const q = a[j]!;
            const bothInsert = p.start === p.end && q.start === q.end;
            const collide = bothInsert ? p.start === q.start : p.start < q.end && q.start < p.end;
            expect(collide).toBe(false);
          }
        }
        // every applied patch passes protection: it touches no region, or is a rule patch that
        // matches one region exactly
        for (const p of a) {
          for (const r of state.regions) {
            const exact = p.start === r.start && p.end === r.end;
            if (exact) {
              expect(p.origin).toBe("rule");
              continue;
            }
            const hits =
              p.start === p.end
                ? r.start < p.start && p.start < r.end
                : p.start < r.end && r.start < p.end;
            expect(hits).toBe(false);
          }
        }
      }),
      { numRuns: 300 },
    );
  });

  it("applying a set at once equals applying the accepted patches one at a time", () => {
    fc.assert(
      fc.property(scenario, ({ html, edits }) => {
        const state0 = build(html, edits);
        const all = applyPatches(
          state0,
          state0.patches.map((p) => p.id),
        );
        const accepted = all.applied.map((p) => p.id);
        let seq = build(html, edits);
        for (const id of [...accepted].reverse()) {
          const r = applyPatches(seq, [id]);
          expect(r.rejected).toEqual([]);
          seq = r.state;
        }
        expect(seq.current).toBe(all.state.current);
      }),
      { numRuns: 300 },
    );
  });

  it("a rejected or stale patch never changes the text", () => {
    fc.assert(
      fc.property(scenario, ({ html, edits }) => {
        const state0 = build(html, edits);
        const r = applyPatches(
          state0,
          state0.patches.map((p) => p.id),
        );
        const only = build(html, edits);
        const appliedOnly = applyPatches(
          only,
          r.applied.map((p) => p.id),
        );
        expect(appliedOnly.state.current).toBe(r.state.current);
      }),
      { numRuns: 200 },
    );
  });
});
