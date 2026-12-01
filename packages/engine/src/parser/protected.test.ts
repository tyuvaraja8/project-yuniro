import { describe, expect, it } from "vitest";
import { sfmcProfile } from "../profiles/sfmc.js";
import { findProtectedRegions, maskRegions } from "./protected.js";

const regions = (html: string) =>
  findProtectedRegions(html, sfmcProfile).map((r) => ({
    kind: r.kind,
    text: html.slice(r.start, r.end),
    closed: r.closed,
  }));

describe("findProtectedRegions", () => {
  it("finds a closed AMPscript block, including newlines and HTML-looking strings", () => {
    const html = 'a %%[ SET @x = "<b>"\n IF @n < 3 THEN SET @y = 1 ENDIF ]%% b';
    expect(regions(html)).toEqual([
      { kind: "ampBlock", text: html.slice(2, html.length - 2), closed: true },
    ]);
  });

  it("finds inline AMPscript with nested parens and quotes", () => {
    const html = 'Hi %%=IIF(Empty(@fn),"there",@fn)=%%, bye';
    expect(regions(html)).toEqual([
      { kind: "inlineAmp", text: '%%=IIF(Empty(@fn),"there",@fn)=%%', closed: true },
    ]);
  });

  it("classifies personalization tokens and system strings", () => {
    const html = "%%FirstName%% %%unsub_center_url%% %%View_Email_URL%% %%_subscriberkey%%";
    expect(regions(html).map((r) => [r.kind, r.text])).toEqual([
      ["token", "%%FirstName%%"],
      ["system", "%%unsub_center_url%%"],
      ["system", "%%View_Email_URL%%"],
      ["system", "%%_subscriberkey%%"],
    ]);
  });

  it("finds tokens inside attributes", () => {
    const html = '<a href="%%view_email_url%%" title="Hi %%FirstName%%">x</a>';
    expect(regions(html).map((r) => r.text)).toEqual(["%%view_email_url%%", "%%FirstName%%"]);
  });

  it("treats a downlevel-hidden mso block as one region and ignores what is inside", () => {
    const html =
      'x<!--[if mso]><table><tr><td><a href="%%u%%">%%FirstName%%</a></td></tr></table><![endif]-->y';
    const r = regions(html);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ kind: "mso", closed: true });
    expect(r[0]?.text.startsWith("<!--[if mso]>")).toBe(true);
    expect(r[0]?.text.endsWith("<![endif]-->")).toBe(true);
  });

  it("handles other mso conditions (gte mso 9) case-insensitively", () => {
    const html = "<!--[IF gte mso 9]><xml>x</xml><![ENDIF]-->";
    expect(regions(html)).toEqual([{ kind: "mso", text: html, closed: true }]);
  });

  it("protects only the opener and closer of a downlevel-revealed block", () => {
    const html = "<!--[if !mso]><!--><p>%%FirstName%%</p><!--<![endif]-->";
    expect(regions(html).map((r) => [r.kind, r.text])).toEqual([
      ["mso", "<!--[if !mso]><!-->"],
      ["token", "%%FirstName%%"],
      ["mso", "<!--<![endif]-->"],
    ]);
  });

  it("does not make a region out of an unclosed mso comment", () => {
    expect(regions("<!--[if mso]><p>never closed</p>")).toEqual([]);
  });

  it("extends an unclosed AMPscript block to the end of its line only", () => {
    const html = "a %%[ IF @x == 1 THEN\n<p>%%unsub_center_url%%</p>";
    const r = regions(html);
    expect(r[0]).toEqual({ kind: "ampBlock", text: "%%[ IF @x == 1 THEN", closed: false });
    // the rest of the email stays visible to the checks
    expect(r[1]).toMatchObject({ kind: "system", text: "%%unsub_center_url%%" });
  });

  it("extends an unclosed inline AMPscript to the end of its line", () => {
    const html = "Hi %%=v(@x\r\nnext %%FirstName%%";
    const r = regions(html);
    expect(r[0]).toEqual({ kind: "inlineAmp", text: "%%=v(@x", closed: false });
    expect(r[1]?.text).toBe("%%FirstName%%");
  });

  it("does not close an unclosed inline AMPscript on the '=' before a following token", () => {
    const html = 'Hi %%=v(@x\n<img src="https://www.example.com/p.gif?k=%%_subscriberkey%%">';
    const r = regions(html);
    expect(r[0]).toEqual({ kind: "inlineAmp", text: "%%=v(@x", closed: false });
    expect(r[1]).toMatchObject({ kind: "system", text: "%%_subscriberkey%%" });
  });

  it("still closes a well-formed inline AMPscript that is followed by a token", () => {
    const html = "%%=v(@a)=%%%%FirstName%%";
    expect(regions(html).map((r) => r.text)).toEqual(["%%=v(@a)=%%", "%%FirstName%%"]);
  });

  it("ignores a stray %% and malformed names", () => {
    expect(regions("100%% sure, %%1bad%% and %% spaced %%")).toEqual([]);
  });

  it("lets the outermost region win when regions nest", () => {
    const html = "<!--[if mso]>%%[ SET @a = 1 ]%% %%Name%%<![endif]-->";
    expect(regions(html)).toHaveLength(1);
  });

  it("returns regions sorted and non-overlapping", () => {
    const html = "%%A%% <!--[if mso]>x<![endif]--> %%=v(@a)=%% %%[ x ]%%";
    const rs = findProtectedRegions(html, sfmcProfile);
    for (let i = 1; i < rs.length; i++) expect(rs[i]!.start).toBeGreaterThanOrEqual(rs[i - 1]!.end);
  });

  it("works with multi-byte characters (offsets are UTF-16 code units)", () => {
    const html = "😀é漢 %%FirstName%% 😀";
    const [r] = findProtectedRegions(html, sfmcProfile);
    expect(html.slice(r!.start, r!.end)).toBe("%%FirstName%%");
  });
});

describe("maskRegions", () => {
  it("returns a string of identical length with regions replaced by placeholders", () => {
    const html = 'a %%[ SET @x = "<b>" ]%% b %%FirstName%% <!--[if mso]><p><![endif]-->';
    const rs = findProtectedRegions(html, sfmcProfile);
    const masked = maskRegions(html, rs);
    expect(masked.length).toBe(html.length);
    for (const r of rs) expect(masked.slice(r.start, r.end)).toBe("_".repeat(r.end - r.start));
    expect(masked).not.toContain("<b>");
    expect(masked).not.toContain("%%");
  });

  it("leaves text outside regions untouched", () => {
    const html = "x %%A%% y";
    const masked = maskRegions(html, findProtectedRegions(html, sfmcProfile));
    expect(masked.slice(0, 2)).toBe("x ");
    expect(masked.slice(-2)).toBe(" y");
  });
});
