import { describe, expect, it } from "vitest";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const f = (html: string, rule: string) => withRule(analyzeForTest(html).findings, rule);

describe("IMG-001: missing alt on a content image", () => {
  it("fails a content image with no alt attribute (blocker), pointing at the img tag", () => {
    const html = '<p>x</p><img src="https://www.example.com/hero.jpg" width="600" height="300">';
    const r = f(html, "IMG-001");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severity: "blocker", category: "image" });
    expect(textOf(html, r[0]!)).toBe(
      '<img src="https://www.example.com/hero.jpg" width="600" height="300">',
    );
  });

  it("passes an image with alt text", () => {
    expect(f('<img src="hero.jpg" alt="Red running shoes">', "IMG-001")).toEqual([]);
  });

  it("passes an intentionally empty alt (decorative image)", () => {
    expect(f('<img src="divider.png" width="600" height="20" alt="">', "IMG-001")).toEqual([]);
    expect(f('<img src="divider.png" alt>', "IMG-001")).toEqual([]);
    expect(f('<img src="divider.png" alt="  ">', "IMG-001")).toEqual([]);
  });

  it("excludes 1x1 tracking pixels and spacers", () => {
    for (const html of [
      '<img src="https://www.example.com/open.gif" width="1" height="1">',
      '<img src="https://www.example.com/s.gif" width="600" height="1">',
      '<img src="https://www.example.com/s.gif" width="2" height="40">',
      '<img src="https://www.example.com/spacer.gif">',
      '<img src="https://www.example.com/track/pixel?id=%%_subscriberkey%%">',
      '<img src="https://www.example.com/a.png" style="display:none">',
    ]) {
      expect(f(html, "IMG-001"), html).toEqual([]);
    }
  });

  it("does not treat percentage or large sizes as spacers", () => {
    expect(f('<img src="a.png" width="100%" height="100%">', "IMG-001")).toHaveLength(1);
    expect(f('<img src="a.png" width="3" height="3">', "IMG-001")).toEqual([]);
    expect(f('<img src="a.png" width="50" height="50">', "IMG-001")).toHaveLength(1);
  });

  it("gives no fix", () => {
    expect(analyzeForTest('<img src="a.png" width="500">').patches).toEqual([]);
  });

  it("ignores images inside Outlook-only conditional blocks (protected, not parsed)", () => {
    expect(f('<!--[if mso]><img src="a.png"><![endif]-->', "IMG-001")).toEqual([]);
  });
});

describe("IMG-002: alt text that is a filename or placeholder", () => {
  it("warns on a filename as alt", () => {
    for (const alt of ["IMG_2041.jpg", "hero.PNG", "photo-12.webp", "IMG_20260401_1234.jpg"]) {
      const html = `<img src="a.png" width="400" height="200" alt="${alt}">`;
      const r = f(html, "IMG-002");
      expect(r, alt).toHaveLength(1);
      expect(r[0]!.severity).toBe("warning");
      expect(textOf(html, r[0]!)).toBe(alt);
    }
  });

  it("warns on camera-style or generic placeholders", () => {
    for (const alt of ["DSC00123", "image", "Photo", "picture", "IMG 4021", "graphic"]) {
      expect(f(`<img src="a.png" width="400" alt="${alt}">`, "IMG-002"), alt).toHaveLength(1);
    }
  });

  it("warns when the alt equals the file name from src", () => {
    expect(
      f(
        '<img src="https://www.example.com/img/summer-banner.jpg" width="400" alt="summer-banner">',
        "IMG-002",
      ),
    ).toHaveLength(1);
  });

  it("passes descriptive alt text, including ones containing a dot or token", () => {
    for (const alt of [
      "Red running shoes",
      "Save 20% on shoes. Ends Friday.",
      "Hi %%FirstName%%",
    ]) {
      expect(f(`<img src="a.png" width="400" alt="${alt}">`, "IMG-002"), alt).toEqual([]);
    }
  });

  it("does not warn on empty alt or on tracking pixels", () => {
    expect(f('<img src="a.png" width="400" alt="">', "IMG-002")).toEqual([]);
    expect(f('<img src="p.gif" width="1" height="1" alt="IMG_1.jpg">', "IMG-002")).toEqual([]);
  });
});
