import { describe, expect, it } from "vitest";
import { BrandConfigSchema } from "../config/brand.js";
import { analyzeForTest, withRule } from "./testing.js";

/**
 * Gmail clipping, checked on a corpus of emails built at exact sizes (generated here rather than
 * committed, so no large files live in the repository). Sizes are UTF-8 bytes, as Gmail counts them.
 */

const KB = 1024;
const enc = new TextEncoder();
const bytes = (s: string): number => enc.encode(s).length;

const HEAD =
  '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p>Hello there, thanks for subscribing to the Brightleaf newsletter.</p>';
const UNSUB =
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p>';
const TAIL = "</body></html>";

/** An email of exactly `size` bytes with the unsubscribe link at the start, the middle or the end. */
function email(size: number, unsub: "top" | "end" | "none", filler = "x"): string {
  const unsubPart = unsub === "none" ? "" : UNSUB;
  const fixed = bytes(HEAD + unsubPart + TAIL) + bytes("<!---->");
  const padding = filler.repeat(Math.floor((size - fixed) / bytes(filler)));
  const comment = `<!--${padding}-->`;
  const html =
    unsub === "top"
      ? HEAD + unsubPart + comment + TAIL
      : unsub === "end"
        ? HEAD + comment + unsubPart + TAIL
        : HEAD + comment + TAIL;
  return html;
}

const sizing = (html: string, brand?: ReturnType<typeof BrandConfigSchema.parse>) =>
  withRule(analyzeForTest(html, brand ? { brand } : {}).findings, "SPAM-002");

describe("Gmail clipping: the exact boundaries", () => {
  it.each([
    [80, undefined],
    [89.9, undefined],
    [90, "near-limit"],
    [95, "near-limit"],
    [101.9, "near-limit"],
    [102, "clipped"],
    [103, "clipped"],
    [150, "clipped"],
  ])("%s KB gives %s", (kb, level) => {
    const html = email(Math.round(kb * KB), "top");
    expect(Math.abs(bytes(html) - kb * KB)).toBeLessThan(8);
    const found = sizing(html);
    if (level === undefined) expect(found).toEqual([]);
    else expect(found[0]!.evidence).toMatchObject({ level });
  });

  it("counts UTF-8 bytes, not characters (100,000 two-byte characters is about 195 KB)", () => {
    const html = email(60 * KB, "top", "é").replace("<!--", "<!--" + "é".repeat(40_000));
    expect(html.length).toBeLessThan(80 * KB);
    expect(bytes(html)).toBeGreaterThan(102 * KB);
    expect(sizing(html)[0]!.evidence).toMatchObject({ level: "clipped" });
  });

  it("reports the size in the evidence", () => {
    const [f] = sizing(email(105 * KB, "top"));
    expect(Number((f!.evidence as { bytes: number }).bytes)).toBeGreaterThan(104 * KB);
  });
});

describe("Gmail clipping: what is lost", () => {
  it("says the unsubscribe link will be cut off when it sits past the clipping point", () => {
    const [f] = sizing(email(110 * KB, "end"));
    expect(f!.evidence).toMatchObject({ level: "clipped", unsubscribeClipped: true });
    expect(f!.message).toMatch(/including the unsubscribe link/i);
  });

  it("says the unsubscribe link is safe when it comes before the clipping point", () => {
    const [f] = sizing(email(110 * KB, "top"));
    expect(f!.evidence).toMatchObject({ level: "clipped", unsubscribeClipped: false });
    expect(f!.message).toMatch(/unsubscribe link comes before that point/i);
    expect(f!.message).not.toMatch(/including the unsubscribe link/i);
  });

  it("does not claim anything about an unsubscribe link when there is none to find", () => {
    const [f] = sizing(email(110 * KB, "none"));
    expect(f!.evidence).not.toHaveProperty("unsubscribeClipped");
    expect(f!.message).not.toMatch(/unsubscribe/i);
  });

  it("measures the clipping point in bytes from the start, so a link just inside the limit is safe", () => {
    const base = email(110 * KB, "none");
    const insideAt = 100 * KB;
    const html = base.replace(
      "<!--",
      `<!--${"x".repeat(insideAt - bytes(HEAD))}--><p><a href="%%unsub_center_url%%">Unsubscribe</a></p><!--`,
    );
    const [f] = sizing(html);
    expect(f!.evidence).toMatchObject({ unsubscribeClipped: false });
  });

  it("notes how much of the email is embedded images, which Gmail counts too", () => {
    const image = `<img src="data:image/png;base64,${"A".repeat(60 * KB)}" alt="Logo" width="600" height="200">`;
    const html = email(105 * KB, "top").replace(TAIL, image + TAIL);
    const [f] = sizing(html);
    expect(
      Number((f!.evidence as { embeddedImageBytes: number }).embeddedImageBytes),
    ).toBeGreaterThan(59 * KB);
    expect(f!.message).toMatch(/embedded images? (take|takes) up about \d+ KB/i);
    const plain = sizing(email(105 * KB, "top"))[0]!;
    expect(plain.message).not.toMatch(/embedded image/i);
  });

  it("near the limit it warns without claiming anything is cut off yet", () => {
    const [f] = sizing(email(95 * KB, "top"));
    expect(f!.message).toMatch(/close to/i);
    expect(f!.message).not.toMatch(/cut off\./i);
  });
});

describe("Gmail clipping follows the brand's sizes", () => {
  const strict = BrandConfigSchema.parse({ brand: "s", size: { warnKb: 60, clipKb: 80 } });
  it("uses the brand's warning and clipping sizes, and the message names the brand's clipping size", () => {
    expect(sizing(email(70 * KB, "top"), strict)[0]!.evidence).toMatchObject({
      level: "near-limit",
    });
    const clipped = sizing(email(85 * KB, "top"), strict)[0]!;
    expect(clipped.evidence).toMatchObject({ level: "clipped" });
    expect(clipped.message).toContain("80 KB");
  });
});
