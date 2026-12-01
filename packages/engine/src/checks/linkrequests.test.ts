import { describe, expect, it } from "vitest";
import { linkRequestsFor } from "../analyze.js";
import { BrandConfigSchema } from "../config/brand.js";

const brand = BrandConfigSchema.parse({
  brand: "t",
  ownDomains: ["example.com"],
  tokenSampleValues: { pid: "123" },
});
const a = (href: string, text = "Shop") => `<a href="${href}">${text}</a>`;
const req = (html: string, b = brand) => linkRequestsFor({ html, brand: b });
const urls = (html: string) => req(html).map((r) => r.url);

describe("linkRequestsFor: which links get checked", () => {
  it("lists web links in document order, once each", () => {
    expect(
      urls(
        a("https://www.example.com/a") +
          a("https://www.example.com/b") +
          a("https://www.example.com/a"),
      ),
    ).toEqual(["https://www.example.com/a", "https://www.example.com/b"]);
  });

  it("leaves out exempt links, placeholders and internal hosts", () => {
    const html =
      a("mailto:hi@example.com") +
      a("tel:+15555550100") +
      a("#top") +
      a("%%unsub_center_url%%") +
      a("%%=RedirectTo(@u)=%%") +
      a("") +
      a("TBD") +
      a("javascript:void(0)") +
      a("https://staging.example.com/x") +
      a("http://localhost:3000/y") +
      a("https://192.168.1.10/offer");
    expect(urls(html)).toEqual([]);
  });

  it("keeps suspicious but external links (they are still the email's own links)", () => {
    expect(urls(a("https://bit.ly/abc") + a("https://www.exampl3.com/x"))).toEqual([
      "https://bit.ly/abc",
      "https://www.exampl3.com/x",
    ]);
  });

  it("trims whitespace and decodes &amp; so the url matches the result key", () => {
    expect(urls(a("  https://www.example.com/a?x=1&amp;y=2 "))).toEqual([
      "https://www.example.com/a?x=1&y=2",
    ]);
  });

  it("resolves a token with a brand sample value, and skips a link it cannot resolve", () => {
    expect(
      urls(
        a("https://www.example.com/p/%%pid%%") +
          a("https://www.example.com/q/%%unknown%%") +
          a("https://%%host%%/x"),
      ),
    ).toEqual(["https://www.example.com/p/123"]);
  });

  it("asks for the www probe on apex links only", () => {
    const r = req(
      a("https://example.net/sale") +
        a("https://www.example.net/sale") +
        a("https://shop.example.net/x"),
    );
    expect(r.find((x) => x.url === "https://example.net/sale")?.checkWww).toBe(true);
    expect(r.filter((x) => x.checkWww)).toHaveLength(1);
  });

  it("does not probe www for shorteners or other suspicious apex hosts", () => {
    expect(req(a("https://bit.ly/abc"))[0]!.checkWww).toBe(false);
  });

  it("also asks for the https version of an http link, so the https fix can be offered", () => {
    expect(urls(a("http://www.example.com/terms"))).toEqual([
      "http://www.example.com/terms",
      "https://www.example.com/terms",
    ]);
  });

  it("does not repeat the https twin when the email already links to it", () => {
    expect(urls(a("http://www.example.com/terms") + a("https://www.example.com/terms"))).toEqual([
      "http://www.example.com/terms",
      "https://www.example.com/terms",
    ]);
  });

  it("returns schema-valid requests and is deterministic", () => {
    const html = a("https://example.net/sale") + a("http://www.example.com/terms");
    expect(req(html)).toEqual(req(html));
    for (const r of req(html)) expect(r.url).toMatch(/^https?:\/\//);
  });

  it("does not look at links inside Outlook blocks or comments", () => {
    expect(
      urls(
        '<!--[if mso]><a href="https://www.example.com/hidden">x</a><![endif]--><!-- <a href="https://www.example.com/c">c</a> -->',
      ),
    ).toEqual([]);
  });
});
