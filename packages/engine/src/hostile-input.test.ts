import { describe, expect, it } from "vitest";
import { analyze } from "./analyze.js";

/**
 * Every check reads untrusted email content, up to 2 MB. None may take quadratic time on a hostile
 * message: each payload below is the worst case for some kind of pattern, and the whole analysis
 * must finish in a few seconds.
 */

const MB = 1024 * 1024;
const shell = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}</body></html>`;

const payloads: Array<[string, string]> = [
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
  ["colors without end", shell(`<p style="${"color:#".repeat(MB / 14)}">x</p>`)],
  ["tokens", shell(`<p>${"%%a".repeat(MB / 6)}</p>`)],
  ["exclamations", shell(`<p>${"!".repeat(MB)}</p>`)],
];

describe("hostile input does not make the checks slow", () => {
  it.each(payloads)(
    "%s",
    (_name, html) => {
      expect(html.length).toBeLessThanOrEqual(2 * MB + 4096);
      const started = Date.now();
      const report = analyze({ html, subject: "x".repeat(5000), preheader: "y".repeat(5000) });
      const ms = Date.now() - started;
      expect(report.findings).toBeDefined();
      expect(ms, `${ms} ms`).toBeLessThan(6000);
    },
    30000,
  );
});
