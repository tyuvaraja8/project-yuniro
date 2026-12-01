import { describe, expect, it } from "vitest";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const find = (html: string) => withRule(analyzeForTest(html).findings, "A11Y-005");

describe("A11Y-005: colors that come from an ancestor", () => {
  it("judges text whose color is inherited from the element that sets it, once", () => {
    const html =
      '<td style="background-color:#ffffff;color:#aaaaaa"><p>one</p><p>two</p><p>three</p></td>';
    const r = find(html);
    expect(r).toHaveLength(1); // one finding for the element that sets the color, not one per paragraph
    expect(textOf(html, r[0]!)).toContain("<td");
  });

  it("follows `color: inherit` and <font color>", () => {
    expect(
      find('<td style="background-color:#fff;color:#aaaaaa"><p style="color:inherit">x</p></td>'),
    ).toHaveLength(1);
    expect(find('<td bgcolor="#ffffff"><font color="#aaaaaa">x</font></td>')).toHaveLength(1);
  });

  it("does not guess at links: an unstyled link keeps the browser's own link color", () => {
    expect(
      find(
        '<td style="background-color:#fff;color:#aaaaaa"><a href="https://x.example">link</a></td>',
      ),
    ).toEqual([]);
    expect(
      find(
        '<td style="background-color:#fff;color:#aaaaaa"><a href="https://x.example" style="color:#aaaaaa">link</a></td>',
      ),
    ).toHaveLength(1);
  });

  it("does not say the same thing twice when two elements share the problem", () => {
    const html =
      '<div style="background-color:#ffffff;color:#aaaaaa"><span>a</span><span>b</span></div>';
    expect(find(html)).toHaveLength(1);
  });
});

describe("A11Y-005: backgrounds", () => {
  it("looks through a transparent background to the one behind it", () => {
    expect(
      find(
        '<div style="background:#ffffff"><p style="background-color:transparent;color:#aaaaaa">x</p></div>',
      ),
    ).toHaveLength(1);
    expect(
      find(
        '<div style="background:#ffffff"><p style="background-color:rgba(0,0,0,0);color:#aaaaaa">x</p></div>',
      ),
    ).toHaveLength(1);
  });

  it("skips a translucent, gradient or image background (the real color is unknown)", () => {
    expect(find('<p style="background-color:rgba(255,255,255,0.5);color:#aaaaaa">x</p>')).toEqual(
      [],
    );
    expect(find('<p style="background:linear-gradient(#fff,#eee);color:#aaaaaa">x</p>')).toEqual(
      [],
    );
    expect(find('<p style="background:url(a.png) #fff;color:#aaaaaa">x</p>')).toEqual([]);
  });

  it("reads hsl() and the full list of named colors", () => {
    expect(
      find('<p style="background-color:hsl(0,0%,100%);color:hsl(0,0%,67%)">x</p>'),
    ).toHaveLength(1);
    expect(find('<p style="background-color:ghostwhite;color:lightgray">x</p>')).toHaveLength(1);
    expect(find('<p style="background-color:ghostwhite;color:darkslategray">x</p>')).toEqual([]);
  });
});

describe("A11Y-005: translucent text and opacity", () => {
  it("blends translucent text over its background before judging it", () => {
    expect(find('<p style="background-color:#fff;color:rgba(0,0,0,0.3)">x</p>')).toHaveLength(1);
    expect(find('<p style="background-color:#fff;color:rgba(0,0,0,0.9)">x</p>')).toEqual([]);
  });

  it("skips anything the page makes see-through with opacity", () => {
    expect(find('<p style="opacity:0.5;background-color:#fff;color:#aaaaaa">x</p>')).toEqual([]);
    expect(
      find('<div style="opacity:.6"><p style="background-color:#fff;color:#aaaaaa">x</p></div>'),
    ).toEqual([]);
  });
});

describe("A11Y-005: sizes in every unit", () => {
  const sized = (style: string, parent = "font-size:16px") =>
    find(`<div style="${parent}"><p style="${style}">some body text</p></div>`);

  it("works out em, rem, percentages and keywords against the size they inherit", () => {
    expect(sized("font-size:0.75em")).toHaveLength(1); // 12px
    expect(sized("font-size:80%")).toHaveLength(1); // 12.8px
    expect(sized("font-size:0.75rem")).toHaveLength(1); // 12px
    expect(sized("font-size:small")).toHaveLength(1); // 13px
    expect(sized("font-size:0.875rem")).toEqual([]); // 14px
    expect(sized("font-size:1.1em")).toEqual([]); // 17.6px
    expect(sized("font-size:0.5em", "font-size:32px")).toEqual([]); // 16px
    expect(sized("font-size:0.9em", "font-size:12px")).toHaveLength(1); // 10.8px
  });

  it("flags small text set on an ancestor, once, at the element that sets it", () => {
    const html = '<div style="font-size:12px"><p>one</p><p>two</p></div>';
    const r = find(html);
    expect(r).toHaveLength(1);
    expect(textOf(html, r[0]!)).toContain("<div");
  });
});

describe("A11Y-005: what counts as large text", () => {
  const grey = (style: string, tag = "p") =>
    find(`<${tag} style="background-color:#fff;color:#888888;${style}">Heading text</${tag}>`);

  it("treats 14pt bold and 18pt as large, and anything smaller as normal", () => {
    expect(grey("font-size:14pt;font-weight:bold")).toEqual([]); // 18.67px bold: large, 3.54 passes 3
    expect(grey("font-size:13pt;font-weight:bold")).toHaveLength(1); // 17.3px bold: normal, fails 4.5
    expect(grey("font-size:18pt")).toEqual([]); // 24px: large
    expect(grey("font-size:17pt")).toHaveLength(1); // 22.7px not bold: normal
    expect(grey("font-size:20px;font-weight:600")).toEqual([]); // bold from a weight number
  });

  it("knows headings and bold tags are bold, and that an em size can make text large", () => {
    expect(grey("", "h1")).toEqual([]); // 32px by default
    expect(grey("font-size:1.5em")).toEqual([]); // 24px
    expect(
      find(
        '<p style="background-color:#fff;font-size:19px"><b style="color:#888888">Bold lead</b></p>',
      ),
    ).toEqual([]); // large because <b> is bold at 19px
    expect(grey("font-size:19px")).toHaveLength(1); // the same size, not bold
  });
});

describe("A11Y-005: evidence, hidden text and determinism", () => {
  it("names the WCAG criterion", () => {
    const [r] = find('<p style="background-color:#fff;color:#aaaaaa">x</p>');
    expect(r!.evidence).toMatchObject({ wcag: "AA", criterion: "1.4.3", kind: "contrast" });
  });

  it("still skips hidden text, including text hidden by an ancestor", () => {
    expect(find('<div style="display:none;background:#fff;color:#aaa"><p>x</p></div>')).toEqual([]);
    expect(
      find('<div style="visibility:hidden;background:#fff"><p style="color:#aaa">x</p></div>'),
    ).toEqual([]);
  });

  it("gives the same answer every time", () => {
    const html = '<td style="background-color:#fff;color:#aaaaaa;font-size:11px"><p>x</p></td>';
    expect(analyzeForTest(html).findings).toEqual(analyzeForTest(html).findings);
  });
});
