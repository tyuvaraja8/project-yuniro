import { describe, expect, it } from "vitest";
import { analyze } from "./analyze.js";
import { BrandConfigSchema, type BrandConfig } from "./config/brand.js";

/**
 * Every check reads untrusted email content, up to 2 MB. None may take quadratic time on a hostile
 * message: each payload below is the worst case for some kind of pattern, and the whole analysis
 * must finish in a few seconds.
 */

const MB = 1024 * 1024;
const shell = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}</body></html>`;

const manyPhrases = BrandConfigSchema.parse({
  brand: "phrases",
  content: {
    extraLeftoverPhrases: Array.from({ length: 100 }, (_, i) => `placeholder number ${i}`),
  },
  spam: {
    extraPhrases: Array.from({ length: 100 }, (_, i) => `special offer ${i}`),
    allowedPhrases: Array.from({ length: 100 }, (_, i) => `act now ${i}`),
  },
});

const payloads: Array<[string, string, BrandConfig?]> = [
  ["unclosed AMPscript blocks", shell(`<p>${"%%[ ".repeat(MB / 4)}</p>`)],
  ["unclosed inline AMPscript", shell(`<p>${"%%= ".repeat(MB / 4)}</p>`)],
  ["unclosed Outlook conditionals", shell(`<p>${"<!--[if mso]> ".repeat(MB / 13)}</p>`)],
  ["many Outlook blocks and tokens", shell("<!--[if mso]>x<![endif]-->%%a%% ".repeat(MB / 40))],
  ["trigger phrases and AMPscript blocks", shell("<p>order now</p>%%[x]%%".repeat(MB / 30))],
  ["a long brand phrase list on many blocks", shell("<b>x</b>".repeat(MB / 16)), manyPhrases],
  [
    "unsubscribe links by the thousand",
    shell('<a href="https://www.example.com/u">Unsubscribe</a>'.repeat(MB / 56)),
  ],
  ["one huge word", shell(`<p>${"a".repeat(MB)}</p>`)],
  ["one huge multibyte word", shell(`<p>${"é".repeat(MB / 2)}</p>`)],
  ["a huge upper-case word", shell(`<p>${"A".repeat(MB)}</p>`)],
  ["unclosed braces", shell(`<p>${"{{ ".repeat(MB / 6)}</p>`)],
  ["unclosed brackets", shell(`<p>${"[Insert ".repeat(MB / 10)}</p>`)],
  ["dollar braces", shell(`<p>${"${ ".repeat(MB / 6)}</p>`)],
  ["encoded angle brackets", shell(`<p>${"&lt;&lt;x ".repeat(MB / 12)}</p>`)],
  ["digits and spaces", shell(`<p>${"1 ".repeat(MB / 4)}</p>`)],
  ["street-like runs", shell(`<p>${"12 ab ".repeat(MB / 8)}</p>`)],
  ["many tiny tags", shell("<b>x</b>".repeat(MB / 16))],
  ["many links", shell('<a href="https://www.example.com/a">x</a>'.repeat(MB / 90))],
  [
    "nested tables",
    shell("<table><tr><td>".repeat(2000) + "x" + "</td></tr></table>".repeat(2000)),
  ],
  ["many tables", shell("<table><tr><td>a</td></tr></table>".repeat(MB / 36))],
  ["many headings", shell("<h1>a</h1><h3>b</h3>".repeat(MB / 20))],
  [
    "many tracked links",
    shell('<a href="https://www.example.com/a?utm_campaign=A&utm_source=b">x</a>'.repeat(MB / 66)),
  ],
  ["colors without end", shell(`<p style="${"color:#".repeat(MB / 14)}">x</p>`)],
  ["tokens", shell(`<p>${"%%a".repeat(MB / 6)}</p>`)],
  ["exclamations", shell(`<p>${"!".repeat(MB)}</p>`)],
  ["offer-like phrases", shell(`<p>${"save 1% ".repeat(MB / 8)}</p>`)],
  ["offers with no number", shell(`<p>${"up to ".repeat(MB / 6)}</p>`)],
  ["date-like phrases", shell(`<p>${"Mon, Jan ".repeat(MB / 9)}</p>`)],
  ["many near-dates", shell(`<p>${"Fri, Mar 14, 202 ".repeat(MB / 17)}</p>`)],
];

describe("hostile input does not make the checks slow", () => {
  it.each(payloads)(
    "%s",
    (_name, html, brand) => {
      expect(html.length).toBeLessThanOrEqual(2 * MB + 4096);
      const started = Date.now();
      const report = analyze({
        html,
        ...(brand ? { brand } : {}),
        subject: "x".repeat(5000),
        preheader: "y".repeat(5000),
      });
      const ms = Date.now() - started;
      expect(report.findings).toBeDefined();
      expect(ms, `${ms} ms`).toBeLessThan(10_000);
    },
    30000,
  );
});
