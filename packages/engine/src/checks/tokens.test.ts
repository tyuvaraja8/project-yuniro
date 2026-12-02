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

describe("TOK-002 fixes: only where the answer is not a guess", () => {
  const page = (b: string): string =>
    `<html lang="en"><body>${b}<p><a href="%%unsub_center_url%%">Unsubscribe</a> 1 Sample Street, Springfield 12345</p></body></html>`;
  const run = (html: string) => {
    const r = analyzeForTest(html);
    return { r, f: withRule(r.findings, "TOK-002") };
  };
  const applyAll = (html: string) => {
    const r = analyzeForTest(html);
    const ids = r.patches
      .filter((p) => withRule(r.findings, "TOK-002").some((f) => f.id === p.findingId))
      .map((p) => p.id);
    const out = applyPatches(
      createPatchState(html, findProtectedRegions(html, sfmcProfile), r.patches),
      ids,
    );
    return { out, ids };
  };

  const broken = page(
    '<div style="display:none">\n%%[ ENDIF ]%%\n%%[ IF @tier == "Gold" THEN SET @perk = "lounge" ]%%\n%%[ FOR @i = 1 TO 3 DO SET @total = Add(@total, @i) ]%%\n%%=v(@oops</div>',
  );

  it("fixes the four defects of a hidden test block, each as a previewed edit", () => {
    const { f, r } = run(broken);
    expect(f).toHaveLength(4);
    expect(f.every((x) => x.patchIds.length === 1)).toBe(true);
    expect(r.patches.every((p) => p.risk === "medium")).toBe(true);
    const { out, ids } = applyAll(broken);
    expect(ids).toHaveLength(4);
    expect(out.rejected).toEqual([]);
    expect(out.state.current).not.toContain("%%[ ENDIF ]%%\n%%[ IF");
    expect(out.state.current).toContain('SET @perk = "lounge" ENDIF ]%%');
    expect(out.state.current).toContain("SET @total = Add(@total, @i) NEXT @i ]%%");
    expect(out.state.current).toContain("%%=v(@oops)=%%</div>");
    expect(withRule(analyzeForTest(out.state.current).findings, "TOK-002")).toEqual([]);
  });

  it("leaves everything else in the email byte-identical", () => {
    const { out } = applyAll(broken);
    expect(
      out.state.current.startsWith('<html lang="en"><body><div style="display:none">\n\n'),
    ).toBe(true);
    expect(out.state.current).toContain("%%unsub_center_url%%");
  });

  it("gives no fix when the opener's body is HTML after the block (where it ends is a person's call)", () => {
    const { f, r } = run(page("%%[ IF @x == 1 THEN ]%%<p>shown</p>"));
    expect(f).toHaveLength(1);
    expect(r.patches.filter((p) => p.findingId === f[0]!.id)).toEqual([]);
    const loop = run(page("%%[ FOR @i = 1 TO 3 DO ]%%<p>row</p>"));
    expect(loop.r.patches.filter((p) => p.findingId === loop.f[0]!.id)).toEqual([]);
  });

  it("gives no fix for a stray closer that sits in a block with other code", () => {
    const { f, r } = run(page("%%[ SET @a = 1 ENDIF ]%%<p>a</p>"));
    expect(f).toHaveLength(1);
    expect(r.patches.filter((p) => p.findingId === f[0]!.id)).toEqual([]);
  });

  it("puts a closer on its own line when the block ends with a line comment", () => {
    const html = page("%%[ IF @x == 1 THEN SET @a = 1 // keep this\n ]%%<p>a</p>");
    const { out } = applyAll(html);
    expect(out.state.current).toContain("// keep this\nENDIF ]%%");
  });

  it("closes an output only when its code is plain and parentheses can be counted", () => {
    const ok = applyAll(page('<p>%%=Concat(@a, "x"</p>'));
    expect(ok.out.state.current).toContain('<p>%%=Concat(@a, "x")=%%</p>');
    // an unclosed string means the end of the code can not be known
    const open = run(page('<p>%%=Concat(@a, "x</p>'));
    expect(open.r.patches.filter((p) => p.findingId === open.f[0]!.id)).toEqual([]);
    // inside a tag's attribute the missing end could be anywhere
    const attr = run(page('<a href="%%=RedirectTo(@u">go</a>'));
    expect(attr.r.patches.filter((p) => attr.f.some((x) => x.id === p.findingId))).toEqual([]);
  });

  it("never edits code inside an Outlook conditional", () => {
    const html = page("<!--[if mso]>%%[ IF @x == 1 THEN SET @a = 1 ]%%<![endif]-->");
    const { f, r } = run(html);
    expect(f).toHaveLength(1);
    expect(r.patches.filter((p) => p.findingId === f[0]!.id)).toEqual([]);
  });
});

describe("TOK-002 fixes: refusals the review asked for", () => {
  const page = (b: string): string =>
    `<html lang="en"><body>${b}<p><a href="%%unsub_center_url%%">Unsubscribe</a> 1 Sample Street, Springfield 12345</p></body></html>`;
  const fixesFor = (html: string) => {
    const r = analyzeForTest(html);
    const f = withRule(r.findings, "TOK-002");
    return { f, patches: r.patches.filter((p) => f.some((x) => x.id === p.findingId)), r };
  };

  it("does not close an output cut at a < that is an operator, or one with trailing words or a dangling end", () => {
    expect(fixesFor(page('<p>%%=IIF(@n < 5,"a","b")\n</p>')).patches).toEqual([]);
    expect(fixesFor(page("<p>%%=Concat(@a,\n</p>")).patches).toEqual([]);
    expect(fixesFor(page("<p>%%=v(@name Hello there\n</p>")).patches).toEqual([]);
  });

  it("keeps the space between a closed output and the tag after it", () => {
    const html = page("<p>%%=v(@x <b>bold</b></p>");
    const { patches } = fixesFor(html);
    expect(patches).toHaveLength(1);
    expect(patches[0]!.replacement).toBe("%%=v(@x)=%% ");
  });

  it("offers no balance fix while a %%[ block is unclosed (the pairing can not be trusted)", () => {
    const html = page("%%[ IF @a THEN SET @x = 1 ]%%<p>a</p>\n%%[ ENDIF\n<p>b</p>");
    expect(fixesFor(html).patches).toEqual([]);
  });

  it("does not remove an ENDIF that only looks stray because of an open FOR", () => {
    const html = page(
      "%%[ IF @a THEN SET @x = 1 ]%%<p>a</p>%%[ FOR @i = 1 TO 3 DO SET @s = @i ]%%<p>b</p>%%[ ENDIF ]%%",
    );
    const { patches } = fixesFor(html);
    expect(patches.some((p) => p.replacement === "")).toBe(false);
  });

  it("offers no fix when a string or comment is never closed", () => {
    expect(fixesFor(page("%%[ IF @a THEN SET @n = O'Brien ]%%<p>a</p>")).patches).toEqual([]);
    expect(fixesFor(page("%%[ IF @a THEN SET @n = 1 /* note ]%%<p>a</p>")).patches).toEqual([]);
  });

  it("does not read a variable named @do or @then as the keyword", () => {
    expect(fixesFor(page("%%[ FOR @do = 1 TO 3 ]%%<p>a</p>")).patches).toEqual([]);
    expect(fixesFor(page("%%[ IF @then == 1 ]%%<p>a</p>")).patches).toEqual([]);
  });

  it("offers no stray-closer removal when Outlook-conditional code also has IF/ENDIF", () => {
    const html = page("%%[ ENDIF ]%%<!--[if mso]>%%[ IF @x == 1 THEN SET @a = 1 ]%%<![endif]-->");
    expect(fixesFor(html).patches.some((p) => p.replacement === "")).toBe(false);
  });

  it("converges: after the fixes are applied, the check finds nothing and offers nothing", () => {
    const html = page(
      '%%[ ENDIF ]%%%%[ IF @t == "G" THEN SET @p = "l" ]%%%%[ FOR @i = 1 TO 3 DO SET @n = @i ]%%<p>%%=v(@p</p>',
    );
    const r = analyzeForTest(html);
    const ids = r.patches
      .filter((p) => withRule(r.findings, "TOK-002").some((f) => f.id === p.findingId))
      .map((p) => p.id);
    const out = applyPatches(
      createPatchState(html, findProtectedRegions(html, sfmcProfile), r.patches),
      ids,
    );
    expect(out.rejected).toEqual([]);
    expect(fixesFor(out.state.current).f).toEqual([]);
  });
});
