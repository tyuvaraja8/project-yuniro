import { describe, expect, it } from "vitest";
import { findProtectedRegions } from "../parser/protected.js";
import { applyPatches, createPatchState } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const brand = { brand: "t", tokenDefaults: { FirstName: "there" } };

describe("TOK-001: personalization without a fallback", () => {
  it("fails a bare personalization string (blocker) and points at exactly the token", () => {
    const html = "<p>Hi %%FirstName%%,</p>";
    const f = withRule(analyzeForTest(html).findings, "TOK-001");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: "blocker", category: "token" });
    expect(textOf(html, f[0]!)).toBe("%%FirstName%%");
  });

  it("proposes the IIF(Empty()) fallback when the brand has a default, and applying it is exact", () => {
    const html = "<p>Hi %%FirstName%%, welcome</p>";
    const r = analyzeForTest(html, { brand });
    expect(r.patches).toHaveLength(1);
    expect(r.patches[0]!.replacement).toBe(
      '%%=IIF(Empty(AttributeValue("FirstName")), "there", AttributeValue("FirstName"))=%%',
    );
    const state = createPatchState(html, findProtectedRegions(html, sfmcProfile), r.patches);
    const applied = applyPatches(state, [r.patches[0]!.id]);
    expect(applied.rejected).toEqual([]);
    expect(applied.state.current).toBe(
      '<p>Hi %%=IIF(Empty(AttributeValue("FirstName")), "there", AttributeValue("FirstName"))=%%, welcome</p>',
    );
  });

  it("proposes no fix when the brand has no default for that token", () => {
    const r = analyzeForTest("<p>Hi %%PromoCode%%</p>", { brand });
    expect(withRule(r.findings, "TOK-001")).toHaveLength(1);
    expect(r.patches).toEqual([]);
  });

  it("proposes no fix when the default would break the AMPscript string", () => {
    const r = analyzeForTest("<p>Hi %%FirstName%%</p>", {
      brand: { brand: "t", tokenDefaults: { FirstName: 'say "hi"' } },
    });
    expect(r.patches).toEqual([]);
  });

  it("passes system strings and tokens that sit in a plain HTML comment", () => {
    const html =
      '<a href="%%unsub_center_url%%">u</a> %%view_email_url%% <!-- note %%FirstName%% -->';
    expect(withRule(analyzeForTest(html).findings, "TOK-001")).toEqual([]);
  });

  it("passes IIF(Empty()) output (fallback pattern 1)", () => {
    const html = '<p>Hi %%=IIF(Empty(@name),"friend",@name)=%%</p>';
    expect(withRule(analyzeForTest(html).findings, "TOK-001")).toEqual([]);
  });

  it("passes a variable guarded earlier by Empty() (fallback pattern 2)", () => {
    const html =
      '%%[ SET @fn = AttributeValue("FirstName")\n IF Empty(@fn) THEN SET @fn = "there" ENDIF ]%%\n<p>Hi %%=v(@fn)=%%</p>';
    expect(withRule(analyzeForTest(html).findings, "TOK-001")).toEqual([]);
  });

  it("passes a variable assigned through IIF(Empty()) (fallback pattern 3)", () => {
    const html =
      '%%[ SET @fn = IIF(Empty(AttributeValue("FirstName")), "there", AttributeValue("FirstName")) ]%%\n<p>Hi %%=v(@fn)=%%</p>';
    expect(withRule(analyzeForTest(html).findings, "TOK-001")).toEqual([]);
  });

  it("fails a variable set from an attribute with no guard", () => {
    const html = '%%[ SET @fn = AttributeValue("FirstName") ]%%\n<p>Hi %%=v(@fn)=%%</p>';
    const f = withRule(analyzeForTest(html).findings, "TOK-001");
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("blocker");
    expect(textOf(html, f[0]!)).toBe("%%=v(@fn)=%%");
  });

  it("fails a direct AttributeValue output", () => {
    const html = '<p>%%=AttributeValue("City")=%%</p>';
    expect(withRule(analyzeForTest(html).findings, "TOK-001")[0]!.severity).toBe("blocker");
  });

  it("does not guess: unknown variable or function is info 'cannot determine', never a blocker", () => {
    const html = "<p>%%=v(@mystery)=%% %%=SomeCustomFn(@x)=%%</p>";
    const f = withRule(analyzeForTest(html).findings, "TOK-001");
    expect(f.length).toBeGreaterThan(0);
    expect(f.every((x) => x.severity === "info")).toBe(true);
    expect(f.every((x) => x.evidence?.reason === "cannot-determine")).toBe(true);
  });

  it("does not check known non-data functions like RedirectTo", () => {
    const html = '<a href="%%=RedirectTo(@url)=%%">x</a> %%=Concat("a","b")=%%';
    expect(withRule(analyzeForTest(html).findings, "TOK-001")).toEqual([]);
  });

  it("is deterministic", () => {
    const html = "<p>Hi %%FirstName%% %%LastName%%</p>";
    expect(analyzeForTest(html, { brand })).toEqual(analyzeForTest(html, { brand }));
  });
});

describe("TOK-002: malformed or unclosed personalization and AMPscript", () => {
  it("fails an AMPscript block that is opened and never closed", () => {
    const html = "<p>a</p>\n%%[ IF @x == 1 THEN\n<p>b</p>";
    const f = withRule(analyzeForTest(html).findings, "TOK-002");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: "blocker", category: "token" });
    expect(textOf(html, f[0]!).startsWith("%%[")).toBe(true);
  });

  it("fails an unclosed inline AMPscript", () => {
    const html = '<a href="%%=RedirectTo(@u)">x</a>';
    expect(withRule(analyzeForTest(html).findings, "TOK-002")).toHaveLength(1);
  });

  it("fails an IF that is never closed with ENDIF, across blocks", () => {
    const html = "%%[ IF @a == 1 THEN SET @b = 2 ]%%<p>x</p>";
    expect(withRule(analyzeForTest(html).findings, "TOK-002")).toHaveLength(1);
  });

  it("passes balanced IF/ELSEIF/ENDIF and FOR/NEXT, even when the words appear inside strings", () => {
    const html =
      '%%[ IF @a == 1 THEN SET @b = "IF ELSE ENDIF" ELSEIF @a == 2 THEN SET @b = "x" ENDIF FOR @i = 1 TO 3 DO SET @c = @i NEXT @i ]%%<p>ok</p>';
    expect(withRule(analyzeForTest(html).findings, "TOK-002")).toEqual([]);
  });

  it("passes IF opened in one block and closed in another", () => {
    const html = "%%[ IF @a == 1 THEN ]%%<p>shown</p>%%[ ENDIF ]%%";
    expect(withRule(analyzeForTest(html).findings, "TOK-002")).toEqual([]);
  });

  it("fails a token that lost its closing percent signs", () => {
    const html = "<p>Hi %%FirstName,</p>";
    const f = withRule(analyzeForTest(html).findings, "TOK-002");
    expect(f).toHaveLength(1);
    expect(textOf(html, f[0]!)).toBe("%%FirstName");
  });

  it("does not flag percentages, stray double percent signs or well-formed regions", () => {
    const html = "<p>Save 50% off, 100%% sure, %%unsub_center_url%% %%[ SET @a = 1 ]%%</p>";
    expect(withRule(analyzeForTest(html).findings, "TOK-002")).toEqual([]);
  });

  it("gives no fix", () => {
    expect(analyzeForTest("%%[ IF @x").patches).toEqual([]);
  });
});

describe("TOK-002: balance of IF/ENDIF and FOR/NEXT ignores comments and reads Outlook conditionals", () => {
  const tok2 = (body: string) =>
    withRule(analyzeForTest(`<html lang="en"><body>${body}</body></html>`).findings, "TOK-002");

  it("ignores IF, ENDIF, FOR and NEXT written inside AMPscript comments", () => {
    expect(tok2("%%[ /* NEXT best offer */ SET @a = 1 ]%%<p>a</p>")).toEqual([]);
    expect(tok2("%%[ /* FOR each row */ SET @a = 1 ]%%<p>a</p>")).toEqual([]);
    expect(tok2("%%[ // IF this fails\n SET @a = 1 ]%%<p>a</p>")).toEqual([]);
    expect(tok2("%%[ /* don't ENDIF here */ SET @a = 1 ]%%<p>a</p>")).toEqual([]);
  });

  it("still sees real code after a comment, and an apostrophe in a comment does not hide it", () => {
    expect(tok2("%%[ /* it's fine */ IF @x == 1 THEN ]%%<p>a</p>")).toHaveLength(1);
    expect(tok2("%%[ SET @a = 'x' // note ]%%%%[ IF @x == 1 THEN ]%%<p>a</p>")).toHaveLength(1);
  });

  it("a // inside a string is not a comment", () => {
    expect(
      tok2('%%[ SET @u = "https://www.example.com/a" IF @x == 1 THEN ]%%<p>a</p>%%[ ENDIF ]%%'),
    ).toEqual([]);
    expect(
      tok2('%%[ SET @u = "https://www.example.com/a" IF @x == 1 THEN ]%%<p>a</p>'),
    ).toHaveLength(1);
  });

  it("counts AMPscript inside an Outlook conditional, because it still runs", () => {
    expect(
      tok2(
        "%%[ IF @x == 1 THEN ]%%<!--[if mso]>%%[ SET @a = 1 ]%%<![endif]--><p>a</p>%%[ ENDIF ]%%",
      ),
    ).toEqual([]);
    expect(tok2("<!--[if mso]>%%[ IF @x == 1 THEN ]%%<![endif]--><p>a</p>%%[ ENDIF ]%%")).toEqual(
      [],
    );
    expect(tok2("<!--[if mso]>%%[ IF @x == 1 THEN ]%%<![endif]--><p>a</p>")).toHaveLength(1);
  });
});
