import { describe, expect, it } from "vitest";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const f = (html: string, rule: string) => withRule(analyzeForTest(html).findings, rule);

describe("SPAM-001: spam-risk signals (info only)", () => {
  it("flags trigger phrases at their location, as info", () => {
    const html = `<p>${words(30)} ACT NOW and you are a winner</p>`;
    const r = f(html, "SPAM-001");
    expect(r.length).toBeGreaterThanOrEqual(2);
    expect(r.every((x) => x.severity === "info")).toBe(true);
    expect(r.map((x) => textOf(html, x).toLowerCase())).toEqual(
      expect.arrayContaining(["act now", "winner"]),
    );
  });

  it("flags FREE followed by exclamation marks", () => {
    expect(f(`<p>${words(30)} FREE!!! gift</p>`, "SPAM-001").length).toBeGreaterThan(0);
  });

  it("does not flag everyday uses of single words like free shipping", () => {
    expect(f(`<p>${words(30)} Free shipping over 50 dollars</p>`, "SPAM-001")).toEqual([]);
  });

  it("flags an almost image-only email (under 20 words with content images)", () => {
    const html = '<img src="a.png" width="600" height="400" alt="Sale"><p>Short text</p>';
    const r = f(html, "SPAM-001");
    expect(r).toHaveLength(1);
    expect(r[0]!.evidence).toMatchObject({ reason: "image-heavy" });
  });

  it("does not flag a text-rich email or an email with no content images", () => {
    expect(
      f(`<img src="a.png" width="600" height="400" alt="Sale"><p>${words(40)}</p>`, "SPAM-001"),
    ).toEqual([]);
    expect(f("<p>Short text</p>", "SPAM-001")).toEqual([]);
  });

  it("flags very high link density", () => {
    const links = Array.from(
      { length: 14 },
      (_, i) => `<a href="https://www.example.com/${i}">item ${i}</a>`,
    ).join(" ");
    const r = f(`<p>${words(10)}</p>${links}`, "SPAM-001");
    expect(r.some((x) => x.evidence?.reason === "link-density")).toBe(true);
  });

  it("never produces anything above info, whatever the content", () => {
    const html = `<p>ACT NOW winner FREE!!! ${words(5)}</p><img src="a.png" alt="x" width="500">`;
    expect(
      analyzeForTest(html)
        .findings.filter((x) => x.ruleId === "SPAM-001")
        .every((x) => x.severity === "info"),
    ).toBe(true);
  });
});

describe("SPAM-002: Gmail clipping size", () => {
  const pad = (bytes: number) => `<p>${"a".repeat(bytes)}</p>`;

  it("passes under 90 KB", () => {
    expect(f(pad(80 * 1024), "SPAM-002")).toEqual([]);
  });

  it("warns near the limit (90 KB and up)", () => {
    const r = f(pad(91 * 1024), "SPAM-002");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severity: "warning", category: "spam" });
    expect(r[0]!.evidence).toMatchObject({ level: "near-limit" });
  });

  it("gives a stronger message over 102 KB", () => {
    const r = f(pad(103 * 1024), "SPAM-002");
    expect(r).toHaveLength(1);
    expect(r[0]!.evidence).toMatchObject({ level: "clipped" });
    expect(r[0]!.message).toMatch(/cut off|clipped/i);
  });

  it("measures bytes, not characters", () => {
    expect(f(`<p>${"é".repeat(46 * 1024)}</p>`, "SPAM-002")).toHaveLength(1); // 92 KB in UTF-8
  });
});
