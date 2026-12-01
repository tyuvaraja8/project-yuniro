import { describe, expect, it } from "vitest";
import { analyzeForTest, textOf, withRule } from "./testing.js";

/** Phase 2 depth for CMP-002 (address), TXT-001 (leftover text) and SPAM-001 (spam signals). */

const cmp = (html: string) => withRule(analyzeForTest(html).findings, "CMP-002");
const txt = (html: string, input: { subject?: string; preheader?: string } = {}) =>
  withRule(analyzeForTest(html, input).findings, "TXT-001");
const spam = (html: string, input: { subject?: string } = {}) =>
  withRule(analyzeForTest(html, input).findings, "SPAM-001");
const reason = (f: { evidence?: Record<string, unknown> }) => String(f.evidence?.reason);

describe("CMP-002: more kinds of address", () => {
  const footer = (line: string) => `<p>Thanks for reading.</p><p>${line}</p>`;

  it.each([
    ["a PO box", "Brightleaf Goods, PO Box 1234, Springfield"],
    ["a dotted P.O. box", "Brightleaf Goods, P.O. Box 77, Springfield"],
    ["an Australian state and postcode", "12 Example Lane, Sydney NSW 2000"],
    ["a Dutch postcode", "Voorbeeldlaan 4, 1234 AB Amsterdam"],
    ["a Japanese postal code", "〒100-0001 Tokyo, Chiyoda 1-1"],
    ["a French street", "14 rue Exemple, Paris"],
    ["a Spanish street", "27 Calle Ejemplo, Madrid"],
    ["a German street", "Beispielstraße 12, Berlin"],
    ["a German street, ASCII spelling", "Beispielstrasse 12, Berlin"],
    ["a UK postcode", "1 Example Road, London SW1A 1AA"],
    ["a Canadian postcode", "1 Example Street, Toronto M5V 3L9"],
  ])("accepts %s", (_name, line) => {
    expect(cmp(footer(line))).toEqual([]);
  });

  it("accepts an <address> element with text in it", () => {
    expect(cmp(footer("<address>Brightleaf Goods, Building 4, Springfield</address>"))).toEqual([]);
  });

  it("does not accept an empty <address> element or text with no address in it", () => {
    expect(cmp("<p>Hi</p><address></address>")).toHaveLength(1);
    expect(
      cmp(footer("Brightleaf Goods. You are receiving this email because you subscribed.")),
    ).toHaveLength(1);
  });

  it("does not look inside comments or Outlook-only blocks for an address", () => {
    expect(cmp("<p>Hi</p><!-- 100 Sample Street, Springfield 12345 -->")).toHaveLength(1);
  });
});

describe("TXT-001: more kinds of leftover text", () => {
  it.each([
    ["double braces", "Hi {{first_name}}, welcome", "{{first_name}}"],
    ["a dollar-brace placeholder", "Hi ${customer.name}, welcome", "${customer.name}"],
    [
      "encoded double angle brackets",
      "Hi &lt;&lt;FirstName&gt;&gt;, welcome",
      "&lt;&lt;FirstName&gt;&gt;",
    ],
    ["an object printed as text", "Your order [object Object] shipped", "[object Object]"],
    ["a spreadsheet error", "Total: #NAME? today", "#NAME?"],
    ["a reference error", "Total: #REF! today", "#REF!"],
    ["editor filler text", "Your text here", "Your text here"],
    ["headline filler", "Headline goes here", "Headline goes here"],
    ["image filler", "Image goes here", "Image goes here"],
    ["an insert instruction without brackets", "Insert image here", "Insert image here"],
    ["an editor prompt", "Click to edit this text", "Click to edit"],
    ["sample text", "Sample text for the offer", "Sample text"],
  ])("flags %s", (_name, text, expected) => {
    const html = `<p>${text}</p>`;
    const r = txt(html);
    expect(r).toHaveLength(1);
    expect(textOf(html, r[0]!).toLowerCase()).toBe(expected.toLowerCase());
  });

  it("does not flag everyday words, braces in styles, or text inside AMPscript", () => {
    for (const t of [
      "Your text arrived here safely",
      "Please click to read more",
      "See the headline above",
      "A sample of our work",
      "An image of the shop",
      "Use { and } like this",
    ]) {
      expect(txt(`<p>${t}</p>`), t).toEqual([]);
    }
    expect(txt("<style>.a{color:red}</style><p>Hello</p>")).toEqual([]);
    expect(txt("%%[ SET @x = '{{not copy}}' ]%%<p>Hello</p>")).toEqual([]);
  });

  it("flags placeholders in the subject and the preheader, pointing at the field", () => {
    const html = "<p>Hello there</p>";
    const s = txt(html, { subject: "[Insert subject line]" });
    expect(s).toHaveLength(1);
    expect(s[0]!.evidence).toMatchObject({ field: "subject", text: "[Insert subject line]" });
    const p = txt(html, { preheader: "TODO write preheader" });
    expect(p[0]!.evidence).toMatchObject({ field: "preheader", text: "TODO" });
    expect(txt(html, { subject: "Spring sale", preheader: "New arrivals" })).toEqual([]);
    expect(txt(html)).toEqual([]); // not provided is never a problem
  });

  it("flags a placeholder alt text, at the alt value", () => {
    const html =
      '<p>Hello</p><img src="https://www.example.com/a.png" alt="Image goes here" width="600" height="300">';
    const r = txt(html);
    expect(r).toHaveLength(1);
    expect(textOf(html, r[0]!)).toBe("Image goes here");
    expect(
      txt(
        '<img src="https://www.example.com/a.png" alt="Brightleaf spring jacket" width="600" height="300">',
      ),
    ).toEqual([]);
  });

  it("stays a warning with no fix", () => {
    const a = analyzeForTest("<p>TODO</p>");
    expect(withRule(a.findings, "TXT-001")[0]).toMatchObject({ severity: "warning" });
    expect(a.patches).toEqual([]);
  });
});

describe("SPAM-001: more signals (information only)", () => {
  const filler =
    "Our spring collection is now in store and online, with new colors and sizes arriving every week. ";

  it.each([
    "order now",
    "special promotion",
    "while supplies last",
    "no credit check",
    "once in a lifetime",
    "double your income",
    "this is not spam",
    "earn extra cash",
  ])("flags the phrase '%s'", (phrase) => {
    const hits = spam(`<p>${filler}${phrase}</p>`).filter((f) => reason(f) === "trigger-phrase");
    expect(hits.length, phrase).toBe(1);
  });

  it("flags a lot of shouting, but not a few capitalised words or ordinary acronyms", () => {
    const loud =
      "<p>HUGE SALE TODAY ONLY: BIGGEST SAVINGS EVER ON ALL ITEMS, SHOP NOW and save a little more.</p>";
    expect(spam(loud).map(reason)).toContain("shouting");
    expect(
      spam(`<p>${filler}Get the SALE price and free USPS shipping today.</p>`).map(reason),
    ).not.toContain("shouting");
    expect(
      spam(`<p>${filler}${filler}${filler}</p><p>NEW SALE MORE</p>`).map(reason),
    ).not.toContain("shouting");
  });

  it("flags a pile of exclamation marks, but not one or two", () => {
    expect(spam("<p>Wow! Look! Great! Amazing! Now! Buy!</p>").map(reason)).toContain(
      "exclamation-heavy",
    );
    expect(spam(`<p>${filler}Thank you! See you soon!</p>`).map(reason)).not.toContain(
      "exclamation-heavy",
    );
  });

  it("flags trigger phrases in the subject, pointing at the field", () => {
    const r = spam("<p>Hello there</p>", { subject: "Act now: you are a winner" });
    const subjectHits = r.filter((f) => (f.evidence as { field?: string }).field === "subject");
    expect(subjectHits.length).toBeGreaterThanOrEqual(2);
    expect(subjectHits[0]!.evidence).toMatchObject({ reason: "trigger-phrase" });
    expect(spam("<p>Hello there</p>", { subject: "Your spring order has shipped" })).toEqual([]);
  });

  it("never goes above info, whatever the content", () => {
    const html =
      "<p>ACT NOW!!! WINNER! 100% FREE! URGENT! LIMITED TIME! BUY NOW! GUARANTEED! ORDER NOW!</p>";
    const found = spam(html, { subject: "ACT NOW FREE!!!" });
    expect(found.length).toBeGreaterThan(3);
    for (const f of found) expect(f.severity).toBe("info");
  });
});
