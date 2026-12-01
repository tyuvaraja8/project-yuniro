import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "../parser/parse.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { applyPatches, createPatchState, makePatch, originalToCurrent } from "./engine.js";

/**
 * AC-4 on synthetic patches (SPEC section 15): applying every deterministic fix leaves AMPscript,
 * system strings and conditional comments byte-identical. Here the "fixes" are synthetic edits at
 * every link, plus deliberate attacks inside every protected region.
 */
const dir = new URL("../../../../fixtures/sfmc/", import.meta.url);
const names = readdirSync(dir)
  .filter((f) => f.endsWith(".html"))
  .map((f) => f.replace(/\.html$/, ""));

describe("AC-4: protected regions stay byte-identical (synthetic patches over the corpus)", () => {
  for (const name of names) {
    it(name, () => {
      const html = readFileSync(new URL(`${name}.html`, dir), "utf8");
      const doc = parse(html, sfmcProfile);

      const safe = doc.links.map((l, i) =>
        makePatch(html, {
          id: `safe-${i}`,
          findingId: `f-${i}`,
          start: l.href.valueEnd,
          end: l.href.valueEnd,
          replacement: "&synthetic=1",
          reason: "append a parameter",
          risk: "low",
          origin: "rule",
        }),
      );
      const attacks = doc.regions
        .filter((r) => r.end - r.start >= 3)
        .map((r, i) =>
          makePatch(html, {
            id: `attack-${i}`,
            findingId: `fa-${i}`,
            start: r.start + 1,
            end: r.start + 2,
            replacement: "X",
            reason: "must be refused",
            risk: "high",
            origin: "rule",
          }),
        );

      // more attacks: straddle the end of a region, and an llm patch that replaces a whole region
      const straddle = doc.regions.map((r, i) =>
        makePatch(html, {
          id: `straddle-${i}`,
          findingId: `fs-${i}`,
          start: r.end - 1,
          end: Math.min(r.end + 1, html.length),
          replacement: "",
          reason: "must be refused",
          risk: "high",
          origin: "rule",
        }),
      );
      const llmWhole = doc.regions.map((r, i) =>
        makePatch(html, {
          id: `llm-${i}`,
          findingId: `fl-${i}`,
          start: r.start,
          end: r.end,
          replacement: "",
          reason: "must be refused",
          risk: "high",
          origin: "llm",
        }),
      );
      attacks.push(...straddle, ...llmWhole);

      const state = createPatchState(html, doc.regions, [...safe, ...attacks]);
      const result = applyPatches(
        state,
        [...safe, ...attacks].map((p) => p.id),
      );

      expect(result.rejected.map((r) => r.patchId).sort()).toEqual(attacks.map((p) => p.id).sort());
      expect(result.rejected.every((r) => r.reason === "protected-region")).toBe(true);
      expect(result.applied.map((p) => p.id).sort()).toEqual(safe.map((p) => p.id).sort());

      // Independent golden: splice the safe edits by hand, highest offset first.
      let expected = html;
      for (const p of [...safe].sort((a, b) => b.start - a.start)) {
        expected = expected.slice(0, p.start) + p.replacement + expected.slice(p.end);
      }
      expect(result.state.current).toBe(expected);

      for (const r of doc.regions) {
        const s = originalToCurrent(result.state, r.start) as number;
        const e = originalToCurrent(result.state, r.end, "end") as number;
        expect(result.state.current.slice(s, e)).toBe(html.slice(r.start, r.end));
      }
    });
  }
});
