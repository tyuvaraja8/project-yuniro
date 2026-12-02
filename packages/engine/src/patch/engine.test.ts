import { describe, expect, it } from "vitest";
import { findProtectedRegions } from "../parser/protected.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import {
  applyPatches,
  createPatchState,
  currentToOriginal,
  dismissPatch,
  enclosingOriginalSpan,
  insertionPointToOriginal,
  makePatch,
  originalToCurrent,
  type PatchState,
} from "./engine.js";

type Edit = [id: string, start: number, end: number, replacement: string];

const mk = (html: string, edits: Edit[]): PatchState =>
  createPatchState(
    html,
    findProtectedRegions(html, sfmcProfile),
    edits.map(([id, start, end, replacement]) =>
      makePatch(html, {
        id,
        findingId: `f-${id}`,
        start,
        end,
        replacement,
        reason: "test",
        risk: "low",
        origin: "rule",
      }),
    ),
  );

describe("makePatch", () => {
  it("records the original text at the span as `expected`", () => {
    const p = makePatch("hello world", {
      id: "a",
      findingId: "f",
      start: 6,
      end: 11,
      replacement: "there",
      reason: "r",
      risk: "low",
      origin: "rule",
    });
    expect(p.expected).toBe("world");
    expect(p.state).toBe("proposed");
  });
});

describe("applyPatches: golden", () => {
  const html = '<a href="https://example.com/x ">Hi</a> %%FirstName%% <p>end</p>';

  it("applies one patch as an exact splice and marks it applied", () => {
    const start = html.indexOf(" ", html.indexOf("/x") + 2);
    const s = mk(html, [["trim", start, start + 1, ""]]);
    const r = applyPatches(s, ["trim"]);
    expect(r.state.current).toBe('<a href="https://example.com/x">Hi</a> %%FirstName%% <p>end</p>');
    expect(r.state.original).toBe(html);
    expect(r.applied.map((p) => p.id)).toEqual(["trim"]);
    expect(r.rejected).toEqual([]);
    expect(r.state.patches.find((p) => p.id === "trim")?.state).toBe("applied");
  });

  it("does not mutate the previous state (immutable)", () => {
    const s = mk(html, [["a", 0, 2, "<b"]]);
    const r = applyPatches(s, ["a"]);
    expect(s.current).toBe(html);
    expect(s.patches[0]?.state).toBe("proposed");
    expect(r.state).not.toBe(s);
  });

  it("applies several selected patches in descending offset order, re-anchoring once", () => {
    const s = mk("AAA BBB CCC", [
      ["a", 0, 3, "a"],
      ["b", 4, 7, "bbbbb"],
      ["c", 8, 11, ""],
    ]);
    const r = applyPatches(s, ["a", "b", "c"]);
    expect(r.state.current).toBe("a bbbbb ");
    expect(r.state.applied.map((p) => p.id)).toEqual(["c", "b", "a"]);
  });

  it("apply-all equals applying one at a time", () => {
    const edits: Edit[] = [
      ["a", 0, 3, "xx"],
      ["b", 4, 7, "yyyyyy"],
      ["c", 8, 11, "z"],
    ];
    const all = applyPatches(mk("AAA BBB CCC", edits), ["a", "b", "c"]).state.current;
    let s = mk("AAA BBB CCC", edits);
    for (const id of ["c", "a", "b"]) s = applyPatches(s, [id]).state;
    expect(s.current).toBe(all);
  });
});

describe("applyPatches: conflicts", () => {
  it("rejects a patch that overlaps another selected patch and names the conflict", () => {
    const s = mk("0123456789", [
      ["a", 2, 6, "X"],
      ["b", 4, 8, "Y"],
    ]);
    const r = applyPatches(s, ["a", "b"]);
    expect(r.applied.map((p) => p.id)).toEqual(["a"]);
    expect(r.rejected).toEqual([{ patchId: "b", reason: "overlap", conflictsWith: ["a"] }]);
    expect(r.state.current).toBe("01X6789");
  });

  it("marks a proposed patch stale when an applied patch overlaps it", () => {
    const s = mk("0123456789", [
      ["a", 2, 6, "X"],
      ["b", 5, 9, "Y"],
      ["c", 8, 10, "Z"],
    ]);
    const r = applyPatches(s, ["a"]);
    const byId = Object.fromEntries(r.state.patches.map((p) => [p.id, p.state]));
    expect(byId).toEqual({ a: "applied", b: "stale", c: "proposed" });
    expect(r.state.patches.find((p) => p.id === "b")?.note).toMatch(/overlap/i);
  });

  it("treats two insertions at the same point as a conflict", () => {
    const s = mk("abc", [
      ["a", 1, 1, "X"],
      ["b", 1, 1, "Y"],
    ]);
    const r = applyPatches(s, ["a", "b"]);
    expect(r.rejected.map((x) => x.reason)).toEqual(["overlap"]);
  });

  it("allows touching edits (end of one equals start of the next)", () => {
    const s = mk("abcdef", [
      ["a", 0, 3, "X"],
      ["b", 3, 6, "Y"],
    ]);
    expect(applyPatches(s, ["a", "b"]).state.current).toBe("XY");
  });

  it("cannot apply the same patch twice or apply a dismissed one", () => {
    const s = mk("abc", [
      ["a", 0, 1, "X"],
      ["d", 2, 3, "Z"],
    ]);
    const r1 = applyPatches(s, ["a"]);
    expect(applyPatches(r1.state, ["a"]).rejected[0]?.reason).toBe("not-proposed");
    const dismissed = dismissPatch(r1.state, "d");
    expect(dismissed.patches.find((p) => p.id === "d")?.state).toBe("dismissed");
    expect(dismissed.current).toBe("Xbc");
    expect(applyPatches(dismissed, ["d"]).rejected[0]?.reason).toBe("not-proposed");
  });

  it("rejects unknown ids, out-of-range spans and drifted text", () => {
    const base = mk("abc", [["a", 0, 1, "X"]]);
    expect(applyPatches(base, ["nope"]).rejected[0]?.reason).toBe("unknown-patch");
    const input = {
      findingId: "f",
      start: 0,
      end: 1,
      replacement: "X",
      reason: "r",
      risk: "low" as const,
      origin: "rule" as const,
    };
    const bad = createPatchState(
      "abc",
      [],
      [
        { ...makePatch("abc", { id: "r", ...input }), end: 99 },
        { ...makePatch("abc", { id: "m", ...input }), expected: "zzz" },
      ],
    );
    const r = applyPatches(bad, ["r", "m"]);
    expect(r.rejected.map((x) => x.reason)).toEqual(["out-of-range", "mismatch"]);
    expect(r.state.current).toBe("abc");
  });
});

describe("applyPatches: protected regions", () => {
  const html =
    'Hi %%FirstName%% <a href="%%=RedirectTo(@u)=%%">x</a>\n%%[ SET @a = 1 ]%%<!--[if mso]><p>m</p><![endif]-->';

  it("rejects edits inside, straddling or truncating a protected region", () => {
    const tok = html.indexOf("%%FirstName%%");
    const set = html.indexOf("SET");
    const m = html.indexOf("<p>m");
    const s = mk(html, [
      ["inside", tok + 2, tok + 4, "zz"],
      ["straddle", tok - 2, tok + 5, "q"],
      ["amp", set, set + 3, "GET"],
      ["mso", m, m + 4, ""],
      ["insertInside", tok + 5, tok + 5, "!"],
    ]);
    const r = applyPatches(s, ["inside", "straddle", "amp", "mso", "insertInside"]);
    expect(r.applied).toEqual([]);
    expect(r.rejected.every((x) => x.reason === "protected-region")).toBe(true);
    expect(r.state.current).toBe(html);
  });

  it("allows a fix that targets exactly one region (e.g. adding a fallback)", () => {
    const tok = html.indexOf("%%FirstName%%");
    const fix =
      '%%=IIF(Empty(AttributeValue("FirstName")), "there", AttributeValue("FirstName"))=%%';
    const r = applyPatches(mk(html, [["fb", tok, tok + 13, fix]]), ["fb"]);
    expect(r.state.current.startsWith(`Hi ${fix} `)).toBe(true);
  });

  it("allows edits that merely touch a region boundary", () => {
    const tok = html.indexOf("%%FirstName%%");
    const r = applyPatches(
      mk(html, [
        ["pre", tok - 1, tok, ""],
        ["post", tok + 13, tok + 13, ","],
      ]),
      ["pre", "post"],
    );
    expect(r.rejected).toEqual([]);
    expect(r.state.current.startsWith("Hi%%FirstName%%, ")).toBe(true);
  });
});

describe("offset maps", () => {
  it("maps original offsets to current offsets and back", () => {
    const s0 = mk("AAA BBB CCC", [
      ["a", 0, 3, "a"],
      ["c", 8, 11, "cccc"],
    ]);
    const s = applyPatches(s0, ["a", "c"]).state;
    expect(s.current).toBe("a BBB cccc");
    expect(originalToCurrent(s, 4)).toBe(2);
    expect(originalToCurrent(s, 7)).toBe(5);
    expect(originalToCurrent(s, 1)).toBeNull(); // inside a replaced span
    expect(currentToOriginal(s, 2)).toBe(4);
    expect(currentToOriginal(s, 6)).toBe(8); // start boundary of the inserted text
    expect(currentToOriginal(s, 7)).toBeNull(); // strictly inside inserted text
    expect(currentToOriginal(s, 5)).toBe(7);
  });
});

describe("enclosingOriginalSpan: a span in the current text, back in the original", () => {
  // original: `<a href="http://x.com/a">go</a>`; the fix rewrites `http://x.com` into `https://www.x.com`
  const original = '<a href="http://x.com/a">go</a>';
  const from = original.indexOf("http://x.com");
  const to = from + "http://x.com".length;
  const make = () => {
    const base = createPatchState(
      original,
      [],
      [
        makePatch(original, {
          id: "p",
          findingId: "f",
          start: from,
          end: to,
          replacement: "https://www.x.com",
          reason: "r",
          risk: "low",
          origin: "rule",
        }),
      ],
    );
    return applyPatches(base, ["p"]).state;
  };

  it("maps a span that does not touch a replacement exactly as before", () => {
    const state = make();
    const goAt = state.current.indexOf(">go<") + 1;
    const span = enclosingOriginalSpan(state, { start: goAt, end: goAt + 2 });
    expect(original.slice(span.start, span.end)).toBe("go");
  });

  it("maps a span that lies inside replaced text to the whole range that was replaced", () => {
    const state = make();
    const s = state.current.indexOf("www.x.com");
    const span = enclosingOriginalSpan(state, { start: s, end: s + 5 });
    expect(original.slice(span.start, span.end)).toBe("http://x.com");
  });

  it("maps a span that starts before and ends inside replaced text to a range that covers both", () => {
    const state = make();
    const s = state.current.indexOf("href");
    const e = state.current.indexOf("www.") + 2;
    const span = enclosingOriginalSpan(state, { start: s, end: e });
    expect(span.start).toBe(original.indexOf("href"));
    expect(span.end).toBe(to);
  });

  it("always returns a valid range inside the original, for every span in the current text", () => {
    const state = make();
    for (let a = 0; a <= state.current.length; a++) {
      for (let b = a; b <= state.current.length; b += 3) {
        const span = enclosingOriginalSpan(state, { start: a, end: b });
        expect(span.start).toBeGreaterThanOrEqual(0);
        expect(span.end).toBeLessThanOrEqual(original.length);
        expect(span.start).toBeLessThanOrEqual(span.end);
      }
    }
  });
});

describe("a patch may introduce ONE named platform system string, and nothing else protected", () => {
  const original = "<html><body><p>Hi</p></body></html>";
  const at = original.indexOf("</body>");
  const insert = (replacement: string, allowsSystemString?: string) =>
    makePatch(original, {
      id: "p1",
      findingId: "f",
      start: at,
      end: at,
      replacement,
      reason: "r",
      risk: "low",
      origin: "rule",
      ...(allowsSystemString ? { allowsSystemString } : {}),
    });
  const apply = (p: ReturnType<typeof insert>) =>
    applyPatches(createPatchState(original, [], [p]), ["p1"]);

  it("applies an insertion that carries exactly the string it names", () => {
    const out = apply(
      insert('<p><a href="%%unsub_center_url%%">Unsubscribe</a></p>', "unsub_center_url"),
    );
    expect(out.rejected).toEqual([]);
    expect(out.state.current).toContain('<a href="%%unsub_center_url%%">Unsubscribe</a>');
  });

  it("still refuses the same text when the patch does not name it", () => {
    expect(apply(insert('<a href="%%unsub_center_url%%">x</a>')).rejected[0]?.reason).toBe(
      "protected-syntax",
    );
  });

  it("refuses any other protected syntax next to the allowed string", () => {
    for (const extra of ["%%other%%", "%%[ SET @a = 1 ]%%", "%%=Now()=%%", "<!--[if mso]>"]) {
      const out = apply(insert(`<a href="%%unsub_center_url%%">x</a>${extra}`, "unsub_center_url"));
      expect(out.rejected[0]?.reason, extra).toBe("protected-syntax");
    }
  });

  it("refuses a patch that names one string but carries a different one", () => {
    expect(
      apply(insert('<a href="%%view_email_url%%">x</a>', "unsub_center_url")).rejected[0]?.reason,
    ).toBe("protected-syntax");
  });
});

describe("insertionPointToOriginal: a point just before text an applied edit kept as its tail", () => {
  const original = "<html><body><p>Hi</p></body></html>";
  const P = original.indexOf("</body>");
  const first = (replacement: string, end = P + "</body>".length) => {
    const base = createPatchState(
      original,
      [],
      [
        makePatch(original, {
          id: "a",
          findingId: "f",
          start: P,
          end,
          replacement,
          reason: "r",
          risk: "low",
          origin: "rule",
        }),
      ],
    );
    return applyPatches(base, ["a"]).state;
  };

  it("maps like currentToOriginal where that works", () => {
    const state = first("<p>x</p></body>");
    expect(insertionPointToOriginal(state, original.indexOf("<p>Hi"))).toBe(
      original.indexOf("<p>Hi"),
    );
  });

  it("maps the point before a kept closing tag back to where the edit began", () => {
    const state = first("<p>addr</p></body>");
    const at = state.current.lastIndexOf("</body>");
    expect(currentToOriginal(state, at, "start")).toBeNull(); // strictly inside the text the edit wrote
    expect(insertionPointToOriginal(state, at)).toBe(P);
  });

  it("does not guess for a point inside text the edit really wrote, or when the edit did not keep its tail", () => {
    const state = first("<p>addr</p></body>");
    expect(insertionPointToOriginal(state, state.current.indexOf("addr"))).toBeNull();
    const rewritten = first("<footer>x</footer>");
    expect(insertionPointToOriginal(rewritten, rewritten.current.indexOf("x"))).toBeNull();
  });
});

describe("insertionPointToOriginal: a replacement that only happens to end with the original text", () => {
  it("still puts the new insertion before that earlier edit, which applies cleanly", () => {
    const original = "<p>ab</p>";
    const at = original.indexOf("ab");
    const base = createPatchState(
      original,
      [],
      [
        makePatch(original, {
          id: "a",
          findingId: "f",
          start: at,
          end: at + 2,
          replacement: "xab",
          reason: "r",
          risk: "low",
          origin: "rule",
        }),
      ],
    );
    const state = applyPatches(base, ["a"]).state; // <p>xab</p>
    const point = insertionPointToOriginal(state, state.current.indexOf("ab"));
    expect(point).toBe(at);
    const ins = makePatch(original, {
      id: "b",
      findingId: "g",
      start: point!,
      end: point!,
      replacement: "NEW",
      reason: "r",
      risk: "low",
      origin: "rule",
    });
    const out = applyPatches({ ...state, patches: [...state.patches, ins] }, ["b"]);
    expect(out.rejected).toEqual([]);
    expect(out.state.current).toBe("<p>NEWxab</p>");
  });
});
