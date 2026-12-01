import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { sfmcProfile } from "../profiles/sfmc.js";
import { parse } from "./parse.js";
import { findProtectedRegions } from "./protected.js";

const regions = (html: string) =>
  findProtectedRegions(html, sfmcProfile).map((r) => ({
    kind: r.kind,
    text: html.slice(r.start, r.end),
    closed: r.closed,
  }));

describe("review fixes: unclosed AMPscript must not break the markup after it", () => {
  it("keeps the closing quote and tag of an attribute whose inline AMPscript is unclosed", () => {
    const html = '<a href="%%=RedirectTo(@u)">Click</a>\n<p>Hi "there"</p>';
    const r = regions(html);
    expect(r[0]).toEqual({ kind: "inlineAmp", text: "%%=RedirectTo(@u)", closed: false });
    const doc = parse(html, sfmcProfile);
    expect(doc.links).toHaveLength(1);
    expect(doc.links[0]?.text).toBe("Click");
    expect(doc.tags.some((t) => t.name === "p")).toBe(true);
  });

  it("ends an unclosed region at the first angle bracket as well as the line end", () => {
    const html = "%%[ IF @x == 1 THEN <p>after</p>";
    expect(regions(html)[0]).toEqual({
      kind: "ampBlock",
      text: "%%[ IF @x == 1 THEN ",
      closed: false,
    });
  });
});

describe("review fixes: adjacent inline AMPscript", () => {
  it("does not merge two inline calls with literal text between them", () => {
    const html = "%%=v(@a)=%%Smith%%=v(@b)=%%";
    expect(regions(html).map((r) => r.text)).toEqual(["%%=v(@a)=%%", "%%=v(@b)=%%"]);
  });

  it("still treats the = before a following token as part of the token", () => {
    const html = 'Hi %%=v(@x\n<img src="p.gif?k=%%_subscriberkey%%">';
    expect(regions(html)[1]).toMatchObject({ kind: "system", text: "%%_subscriberkey%%" });
  });
});

describe("review fixes: element extents", () => {
  it("never reports a closing tag before the end of its opening tag (property)", () => {
    const alphabet = fc.constantFrom(
      "<svg>",
      "</svg>",
      '<a href="x"/>',
      '<a href="x">',
      "</a>",
      "<p>",
      "</p>",
      "<br/>",
      "<img src=a>",
      "t",
      " ",
      "<math>",
      "</math>",
    );
    fc.assert(
      fc.property(
        fc.array(alphabet, { maxLength: 30 }).map((a) => a.join("")),
        (html) => {
          const doc = parse(html, sfmcProfile);
          for (const t of doc.tags) {
            if (t.closeStart !== undefined) {
              expect(t.closeStart).toBeGreaterThanOrEqual(t.end);
              expect(t.closeEnd).toBeGreaterThan(t.closeStart);
            }
          }
          for (const l of doc.links) {
            if (l.content) expect(l.content.end).toBeGreaterThanOrEqual(l.content.start);
          }
        },
      ),
      { numRuns: 400 },
    );
  });
});
