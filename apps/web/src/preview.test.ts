import { describe, expect, it } from "vitest";
import type { Finding } from "@yuniro/engine";
import { buildPreview, flagged, highlightSegments } from "./preview.js";

const finding = (
  id: string,
  start: number,
  end: number,
  extra: Partial<Finding> = {},
): Finding => ({
  id,
  ruleId: "LINK-003",
  category: "link",
  severity: "blocker",
  source: "rule",
  span: { start, end },
  message: "m",
  patchIds: [],
  status: "open",
  ...extra,
});

const html = '<p>Hello</p><a href="">Shop</a><img src="x.png">';

describe("flagged", () => {
  it("keeps open blockers and warnings only", () => {
    const list = [
      finding("a", 0, 1),
      finding("b", 0, 1, { severity: "warning" }),
      finding("c", 0, 1, { severity: "info" }),
      finding("d", 0, 1, { status: "overridden" }),
      finding("e", 0, 1, { status: "resolved" }),
    ];
    expect(flagged(list).map((f) => f.id)).toEqual(["a", "b"]);
  });
});

describe("highlightSegments", () => {
  it("cuts the text at each span and never loses or repeats a character", () => {
    const s = highlightSegments(html, [
      finding("a", 13, 31),
      finding("b", 31, 48, { severity: "warning" }),
    ]);
    expect(s.map((x) => x.text).join("")).toBe(html);
    expect(s.filter((x) => x.flag).map((x) => [x.flag!.findingId, x.flag!.severity])).toEqual([
      ["a", "blocker"],
      ["b", "warning"],
    ]);
  });

  it("skips a span that overlaps an earlier one, and ignores empty or out-of-range spans", () => {
    const s = highlightSegments(html, [
      finding("a", 0, 20),
      finding("b", 10, 30),
      finding("c", 5, 5),
      finding("d", 0, 9999),
    ]);
    expect(s.map((x) => x.text).join("")).toBe(html);
    expect(s.filter((x) => x.flag).map((x) => x.flag!.findingId)).toEqual(["a"]);
  });

  it("returns the whole text when nothing is flagged", () => {
    expect(highlightSegments(html, [])).toEqual([{ text: html }]);
  });
});

describe("buildPreview", () => {
  const strip = (s: string) =>
    s
      .replace(/^<meta http-equiv="Content-Security-Policy"[^>]*><style>[\s\S]*?<\/style>/, "")
      .replace(/ data-pf="(blocker|warning)"/g, "");

  it("blocks every remote load with a policy at the top of the document", () => {
    const p = buildPreview(html, []);
    expect(p.startsWith('<meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(p).toContain("default-src 'none'");
    expect(p).toContain("img-src data:");
    expect(p).not.toMatch(/https?:\/\/(?!www\.w3\.org)/);
  });

  it("outlines the element a finding points at, and changes nothing else", () => {
    const p = buildPreview(html, [
      finding("a", 13, 31),
      finding("b", 31, 48, { severity: "warning" }),
    ]);
    expect(p).toContain('<a data-pf="blocker" href="">');
    expect(p).toContain('<img data-pf="warning" src="x.png">');
    expect(strip(p)).toBe(html);
  });

  it("lets a blocker win when a warning points at the same element", () => {
    const p = buildPreview(html, [
      finding("w", 13, 20, { severity: "warning" }),
      finding("b", 13, 31),
    ]);
    expect(p).toContain('<a data-pf="blocker"');
    expect(p).not.toContain('data-pf="warning"');
  });

  it("marks nothing for a finding that points at plain text or a closing tag", () => {
    const p = buildPreview(html, [finding("t", 3, 8), finding("c", 8, 12)]);
    expect(p).not.toContain(' data-pf="'); // (the style rule mentions data-pf without a quote)
    expect(strip(p)).toBe(html);
  });

  it("copes with a span past the end of the text", () => {
    expect(strip(buildPreview(html, [finding("x", 999, 1000)]))).toBe(html);
  });

  it("keeps the email's doctype first so the preview does not fall into quirks mode", () => {
    const withDoctype =
      '<!DOCTYPE html>\n<html><head></head><body><a href="x">go</a></body></html>';
    const p = buildPreview(withDoctype, [finding("a", 0, 1)]);
    expect(p.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(p.indexOf("Content-Security-Policy")).toBeGreaterThan(p.indexOf("<!DOCTYPE html>"));
    expect(p).toContain("<html><head></head>");
  });

  it("forbids frames and navigations explicitly, so a refresh or a clicked link goes nowhere", () => {
    const p = buildPreview(html, []);
    expect(p).toContain("frame-src 'none'");
    expect(p).toContain("form-action 'none'");
  });
});
