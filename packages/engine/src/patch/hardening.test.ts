import { describe, expect, it } from "vitest";
import { findProtectedRegions } from "../parser/protected.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { applyPatches, createPatchState, makePatch } from "./engine.js";

type Origin = "rule" | "llm";

function one(
  html: string,
  start: number,
  end: number,
  replacement: string,
  origin: Origin = "rule",
  tweak: Partial<ReturnType<typeof makePatch>> = {},
) {
  const patch = {
    ...makePatch(html, {
      id: "p",
      findingId: "f",
      start,
      end,
      replacement,
      reason: "r",
      risk: "low",
      origin,
    }),
    ...tweak,
  };
  const state = createPatchState(html, findProtectedRegions(html, sfmcProfile), [patch]);
  return applyPatches(state, ["p"]);
}

describe("review fixes: protected regions and LLM patches", () => {
  const html = "%%[ SET @a=1 ]%% and %%FirstName%%";

  it("never lets an llm patch touch a region, even one that matches its exact span", () => {
    const r = one(html, 0, 16, "", "llm");
    expect(r.applied).toEqual([]);
    expect(r.rejected[0]?.reason).toBe("protected-region");
    expect(r.state.current).toBe(html);
  });

  it("still lets a rule patch target exactly one region", () => {
    const r = one(html, 21, 34, "%%=v(@fn)=%%", "rule");
    expect(r.rejected).toEqual([]);
    expect(r.state.current).toBe("%%[ SET @a=1 ]%% and %%=v(@fn)=%%");
  });
});

describe("review fixes: patch numbers and text", () => {
  it("rejects NaN, infinite and fractional offsets", () => {
    for (const [s, e] of [
      [NaN, NaN],
      [0, Infinity],
      [0.5, 2],
      [1, 2.5],
    ] as const) {
      const r = one("hello world", s, e, "Z", "rule", { expected: "" });
      expect(r.rejected[0]?.reason, `${s},${e}`).toBe("out-of-range");
      expect(r.state.current).toBe("hello world");
    }
  });

  it("rejects an edit that would split a surrogate pair", () => {
    const html = "<p>😀</p>"; // the emoji occupies offsets 3 and 4
    for (const [s, e] of [
      [4, 5],
      [3, 4],
      [4, 4],
    ] as const) {
      const r = one(html, s, e, "x");
      expect(r.rejected[0]?.reason, `${s},${e}`).toBe("out-of-range");
    }
    expect(one(html, 3, 5, "x").state.current).toBe("<p>x</p>");
  });

  it("rejects replacement text that would create or alter protected syntax", () => {
    const html = "<p>plain</p> %%A%%";
    for (const bad of ["%%[ ", "x %%Name%% y", "<!--[if mso]>", "<![endif]-->"]) {
      const r = one(html, 3, 8, bad);
      expect(r.rejected[0]?.reason, bad).toBe("protected-syntax");
    }
    expect(one(html, 3, 8, "ordinary text").rejected).toEqual([]);
  });

  it("allows protected syntax in the replacement only when the patch targets a region", () => {
    const html = "Hi %%FirstName%%";
    const r = one(html, 3, 16, '%%=IIF(Empty(@a),"there",@a)=%%');
    expect(r.rejected).toEqual([]);
  });

  it("leaves rejected patches proposed and the patch list untouched", () => {
    const html = "<p>plain</p>";
    const r = one(html, 3, 8, "%%[ ");
    expect(r.state.patches[0]?.state).toBe("proposed");
    expect(r.applied).toEqual([]);
  });
});
