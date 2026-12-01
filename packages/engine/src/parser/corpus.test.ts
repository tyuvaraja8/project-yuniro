import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sfmcProfile } from "../profiles/sfmc.js";
import { MASK_CHAR } from "./protected.js";
import { parse } from "./parse.js";

const dir = new URL("../../../../fixtures/sfmc/", import.meta.url);
const names = readdirSync(dir)
  .filter((f) => f.endsWith(".html"))
  .map((f) => f.replace(/\.html$/, ""));

interface ExpectedRegion {
  kind: string;
  text: string;
  closed: boolean;
}

describe("SFMC parser corpus", () => {
  it("has at least five templates (SPEC Appendix A companion fixtures)", () => {
    expect(names.length).toBeGreaterThanOrEqual(5);
  });

  for (const name of names) {
    describe(name, () => {
      const html = readFileSync(new URL(`${name}.html`, dir), "utf8");
      const expected = JSON.parse(
        readFileSync(new URL(`${name}.regions.json`, dir), "utf8"),
      ) as ExpectedRegion[];
      const doc = parse(html, sfmcProfile);

      it("finds exactly the independently listed protected regions, in order", () => {
        const actual = doc.regions.map((r) => ({
          kind: r.kind,
          text: html.slice(r.start, r.end),
          closed: r.closed,
        }));
        expect(actual).toEqual(expected);
      });

      it("masks to the same length, hiding regions and nothing else (offsets round-trip)", () => {
        expect(doc.masked.length).toBe(html.length);
        let rebuilt = "";
        let at = 0;
        for (const r of doc.regions) {
          expect(doc.masked.slice(at, r.start)).toBe(html.slice(at, r.start));
          expect(doc.masked.slice(r.start, r.end)).toBe(MASK_CHAR.repeat(r.end - r.start));
          rebuilt += html.slice(at, r.start) + html.slice(r.start, r.end);
          at = r.end;
        }
        rebuilt += doc.masked.slice(at);
        expect(rebuilt).toBe(html);
      });

      it("never reports markup inside a protected region", () => {
        for (const t of doc.tags) {
          for (const r of doc.regions) {
            const inside = t.start >= r.start && t.start < r.end;
            expect(inside, `${t.name} at ${t.start} inside ${r.kind}`).toBe(false);
          }
        }
      });

      it("keeps every tag and attribute offset exact", () => {
        for (const t of doc.tags) {
          expect(html[t.start]).toBe("<");
          expect(html[t.end - 1]).toBe(">");
          for (const a of t.attrs) {
            if (a.value !== null) expect(html.slice(a.valueStart, a.valueEnd)).toBe(a.value);
          }
        }
        for (const l of doc.links)
          expect(html.slice(l.href.valueStart, l.href.valueEnd)).toBe(l.href.value);
      });
    });
  }

  it("reports no parse issues for the well-formed templates", () => {
    for (const name of names.filter((n) => n !== "06-malformed")) {
      const html = readFileSync(new URL(`${name}.html`, dir), "utf8");
      expect(parse(html, sfmcProfile).issues, name).toEqual([]);
    }
  });

  it("keeps the CRLF template's line endings byte-exact on disk", () => {
    const crlf = readFileSync(new URL("03-newsletter-crlf.html", dir), "utf8");
    expect(crlf).toContain("\r\n");
    expect(crlf.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
  });
});
