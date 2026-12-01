import { describe, expect, it } from "vitest";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const f = (html: string) => withRule(analyzeForTest(html).findings, "TXT-001");

describe("TXT-001: leftover placeholder text", () => {
  it("flags lorem ipsum (any case) and points at it", () => {
    const html = "<p>Footer Lorem ipsum dolor sit amet</p>";
    const r = f(html);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severity: "warning", category: "content" });
    expect(textOf(html, r[0]!).toLowerCase()).toBe("lorem ipsum");
  });

  it("flags [Insert ...] placeholders and bracketed field names", () => {
    expect(
      textOf("<p>Get [Insert offer here] now</p>", f("<p>Get [Insert offer here] now</p>")[0]!),
    ).toBe("[Insert offer here]");
    expect(f("<p>Hello [Name]</p>")).toHaveLength(1);
    expect(f("<p>Dear [First Name],</p>")).toHaveLength(1);
  });

  it("flags TODO, TBD and XXX as whole uppercase words", () => {
    expect(f("<p>TODO write copy</p>")).toHaveLength(1);
    expect(f("<p>Price TBD</p>")).toHaveLength(1);
    expect(f("<p>Call XXX-XXXX</p>")).toHaveLength(1);
  });

  it("does not flag ordinary words that merely contain those letters", () => {
    for (const t of [
      "Tuesday todos",
      "to-do list",
      "the xxl size",
      "tbdl",
      "Lorem the cat",
      "an [optional] note",
      "all ipsum",
    ]) {
      expect(f(`<p>${t}</p>`), t).toEqual([]);
    }
  });

  it("reports each occurrence separately, in document order", () => {
    const r = f("<p>TODO one</p><p>TBD two</p>");
    expect(r).toHaveLength(2);
    expect(r[0]!.span.start).toBeLessThan(r[1]!.span.start);
  });

  it("ignores script, style, comments and AMPscript string contents", () => {
    expect(
      f("<style>.x{content:'TODO'}</style><script>var a='TODO'</script><!-- TODO -->"),
    ).toEqual([]);
    expect(f('%%[ SET @note = "TODO later" ]%%<p>ok</p>')).toEqual([]);
  });

  it("gives no fix", () => {
    expect(analyzeForTest("<p>TODO</p>").patches).toEqual([]);
  });
});
