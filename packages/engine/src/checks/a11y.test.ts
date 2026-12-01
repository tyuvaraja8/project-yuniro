import { describe, expect, it } from "vitest";
import { findProtectedRegions } from "../parser/protected.js";
import { applyPatches, createPatchState } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const run = (html: string) => analyzeForTest(html);
const f = (html: string, rule: string) => withRule(run(html).findings, rule);

function applyAll(html: string) {
  const r = run(html);
  const state = createPatchState(html, findProtectedRegions(html, sfmcProfile), r.patches);
  return applyPatches(
    state,
    r.patches.map((p) => p.id),
  );
}

describe("A11Y-001: missing page language", () => {
  it("warns when <html> has no lang and offers to add lang", () => {
    const html = "<!DOCTYPE html><html><body>x</body></html>";
    const r = f(html, "A11Y-001");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severity: "warning", category: "accessibility" });
    expect(run(html).patches).toHaveLength(1);
    expect(applyAll(html).state.current).toBe(
      '<!DOCTYPE html><html lang="en"><body>x</body></html>',
    );
  });

  it("passes when lang is present", () => {
    expect(f('<html lang="en-GB"><body>x</body></html>', "A11Y-001")).toEqual([]);
  });

  it("warns on an empty lang but offers no fix", () => {
    const r = run('<html lang=""><body>x</body></html>');
    expect(withRule(r.findings, "A11Y-001")).toHaveLength(1);
    expect(r.patches).toEqual([]);
  });

  it("does nothing for a fragment with no <html> tag", () => {
    expect(f("<p>fragment</p>", "A11Y-001")).toEqual([]);
  });

  it("keeps attributes and AMPscript byte-identical when the fix is applied", () => {
    const html =
      '<html xmlns="http://www.w3.org/1999/xhtml" %%=v(@x)=%%><body>%%FirstName%%</body></html>';
    const out = applyAll(html).state.current;
    expect(out).toBe(html.replace("<html", '<html lang="en"'));
  });
});

describe("A11Y-002: vague link text", () => {
  it("warns on click here, here, read more, learn more", () => {
    for (const t of [
      "Click here",
      "here",
      "Read more",
      "Learn more.",
      "  MORE ",
      "this link",
      "Click here!",
    ]) {
      const html = `<a href="https://www.example.com/a">${t}</a>`;
      const r = f(html, "A11Y-002");
      expect(r, t).toHaveLength(1);
      expect(textOf(html, r[0]!)).toBe(html);
    }
  });

  it("passes descriptive link text and image-only links", () => {
    expect(
      f('<a href="https://www.example.com/a">Shop the spring collection</a>', "A11Y-002"),
    ).toEqual([]);
    expect(
      f('<a href="https://www.example.com/a"><img src="a.png" alt="Shop"></a>', "A11Y-002"),
    ).toEqual([]);
    expect(
      f('<a href="https://www.example.com/a">Read more about our returns policy</a>', "A11Y-002"),
    ).toEqual([]);
  });
});

describe("A11Y-003: heading order", () => {
  it("warns when a level is skipped (h1 then h3)", () => {
    const html = "<h1>A</h1><h3>B</h3>";
    const r = f(html, "A11Y-003");
    expect(r).toHaveLength(1);
    expect(textOf(html, r[0]!)).toContain("<h3>");
  });

  it("passes sequential headings, equal levels, and going back up", () => {
    expect(f("<h1>A</h1><h2>B</h2><h3>C</h3><h2>D</h2><h1>E</h1>", "A11Y-003")).toEqual([]);
    expect(f("<h2>A</h2><h2>B</h2>", "A11Y-003")).toEqual([]);
  });

  it("does not flag emails with no headings", () => {
    expect(f("<p>x</p>", "A11Y-003")).toEqual([]);
  });
});

describe("A11Y-004: layout table role", () => {
  it("warns on a table without role and offers to add role=presentation", () => {
    const html = '<table width="600"><tr><td>x</td></tr></table>';
    expect(f(html, "A11Y-004")).toHaveLength(1);
    expect(applyAll(html).state.current).toBe(
      '<table role="presentation" width="600"><tr><td>x</td></tr></table>',
    );
  });

  it("passes tables that already have a role, and data tables with headers", () => {
    expect(f('<table role="presentation"><tr><td>x</td></tr></table>', "A11Y-004")).toEqual([]);
    expect(f('<table role="none"><tr><td>x</td></tr></table>', "A11Y-004")).toEqual([]);
    expect(f("<table><tr><th>Item</th><th>Price</th></tr></table>", "A11Y-004")).toEqual([]);
  });

  it("does not look inside Outlook-only blocks", () => {
    expect(f("<!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->", "A11Y-004")).toEqual(
      [],
    );
  });
});

describe("A11Y-005: contrast and small text", () => {
  const span = (style: string, text = "Hello there", bg = "") =>
    `<div ${bg ? `style="background-color:${bg}"` : ""}><p style="${style}">${text}</p></div>`;

  it("warns when explicit colors fall below 4.5:1 for normal text", () => {
    const r = f(span("color:#aaaaaa", "Hello", "#ffffff"), "A11Y-005");
    expect(r).toHaveLength(1);
    expect(r[0]!.evidence).toMatchObject({ kind: "contrast", wcag: "AA" });
    expect(Number(r[0]!.evidence?.ratio)).toBeLessThan(4.5);
  });

  it("passes dark-on-light and light-on-dark with enough contrast", () => {
    expect(f(span("color:#222222", "Hello", "#ffffff"), "A11Y-005")).toEqual([]);
    expect(f(span("color:#ffffff", "Hello", "#003366"), "A11Y-005")).toEqual([]);
  });

  it("uses the 3:1 threshold for large text", () => {
    const grey = "color:#888888;font-size:24px";
    expect(f(span(grey, "Big", "#ffffff"), "A11Y-005")).toEqual([]);
    expect(f(span("color:#888888;font-size:16px", "Normal", "#ffffff"), "A11Y-005")).toHaveLength(
      1,
    );
  });

  it("reads bgcolor attributes, rgb() and named colors", () => {
    expect(
      f(
        '<table bgcolor="#ffffff"><tr><td style="color:rgb(200,200,200)">x</td></tr></table>',
        "A11Y-005",
      ),
    ).toHaveLength(1);
    expect(f('<td style="background-color:white;color:silver">x</td>', "A11Y-005")).toHaveLength(1);
  });

  it("does not guess: unknown background, tokens or unparseable colors are skipped", () => {
    expect(f('<p style="color:#cccccc">no background known</p>', "A11Y-005")).toEqual([]);
    expect(f('<td style="background-color:%%bg%%;color:#ffffff">x</td>', "A11Y-005")).toEqual([]);
    expect(f('<td style="background-color:var(--bg);color:#ffffff">x</td>', "A11Y-005")).toEqual(
      [],
    );
    expect(f('<td style="background-color:transparent;color:#ffffff">x</td>', "A11Y-005")).toEqual(
      [],
    );
  });

  it("ignores elements without text", () => {
    expect(
      f(
        '<td style="background-color:#ffffff;color:#eeeeee"><img src="a.png" alt=""></td>',
        "A11Y-005",
      ),
    ).toEqual([]);
  });

  it("warns on body text smaller than 14px, accepting pt and larger sizes", () => {
    expect(f('<p style="font-size:11px">small print</p>', "A11Y-005")).toHaveLength(1);
    expect(f('<p style="font-size:8pt">small print</p>', "A11Y-005")).toHaveLength(1);
    expect(f('<p style="font-size:14px">fine</p>', "A11Y-005")).toEqual([]);
    expect(f('<p style="font-size:11pt">fine</p>', "A11Y-005")).toEqual([]);
  });

  it("skips hidden preheader text and zero font size", () => {
    expect(f('<div style="display:none;font-size:1px">hidden preheader</div>', "A11Y-005")).toEqual(
      [],
    );
    expect(f('<div style="font-size:0">hidden</div>', "A11Y-005")).toEqual([]);
  });

  it("never gives a fix and is deterministic", () => {
    const html = span("color:#aaaaaa;font-size:11px", "Hello", "#ffffff");
    expect(run(html).patches).toEqual([]);
    expect(run(html)).toEqual(run(html));
  });
});
