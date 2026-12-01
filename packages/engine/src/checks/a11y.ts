import type { Tag } from "../parser/parse.js";
import { getAttr } from "../parser/parse.js";
import { contrastRatio, parseColor, type Rgb } from "./color.js";
import { propose } from "./helpers.js";
import type { Check, CheckContext, Proposal } from "./types.js";

/**
 * Accessibility checks A11Y-001 to A11Y-005, mapped to WCAG levels in evidence.
 * Contrast is deliberately conservative: it only judges text whose colors are both explicit
 * (on the element and its nearest background-setting ancestor). Unknown means skipped.
 */

const VAGUE = new Set([
  "click here",
  "here",
  "read more",
  "learn more",
  "more",
  "click",
  "link",
  "this link",
  "click this link",
  "tap here",
  "see more",
]);

export const languageCheck: Check = {
  name: "a11y-language",
  run(ctx) {
    const html = ctx.doc.tags.find((t) => t.name === "html");
    if (!html) return [];
    const lang = ctx.doc.htmlLang;
    if (lang && (lang.value ?? "").trim() !== "") return [];
    const span = { start: html.start, end: html.end };
    return [
      propose(
        "A11Y-001",
        span,
        "The email does not declare its language, so screen readers may read it with the wrong accent.",
        {
          evidence: { wcag: "A", criterion: "3.1.1" },
          fixes: lang
            ? []
            : [
                {
                  start: html.start + 5,
                  end: html.start + 5,
                  replacement: ' lang="en"',
                  reason:
                    "Declare the page language as English. Change it if the email is in another language.",
                  risk: "medium",
                },
              ],
        },
      ),
    ];
  },
};

export const linkTextCheck: Check = {
  name: "a11y-link-text",
  run(ctx) {
    const out: Proposal[] = [];
    for (const l of ctx.doc.links) {
      const norm = l.text
        .toLowerCase()
        .replace(/[\s.!›»>]+$/g, "")
        .trim();
      if (norm !== "" && VAGUE.has(norm)) {
        out.push(
          propose(
            "A11Y-002",
            { start: l.start, end: l.end },
            `The link text "${l.text}" does not say where the link goes. Screen reader users often hear links out of context, so describe the destination.`,
            { evidence: { wcag: "A", criterion: "2.4.4", text: l.text } },
          ),
        );
      }
    }
    return out;
  },
};

export const headingOrderCheck: Check = {
  name: "a11y-headings",
  run(ctx) {
    const out: Proposal[] = [];
    let prev: number | undefined;
    for (const h of ctx.doc.headings) {
      if (prev !== undefined && h.level - prev > 1) {
        out.push(
          propose(
            "A11Y-003",
            { start: h.tag.start, end: h.tag.closeEnd ?? h.tag.end },
            `This heading jumps from level ${prev} to level ${h.level}. Keep heading levels in order so the structure makes sense to screen readers.`,
            { evidence: { wcag: "A", criterion: "1.3.1", text: h.text } },
          ),
        );
      }
      prev = h.level;
    }
    return out;
  },
};

export const layoutTableCheck: Check = {
  name: "a11y-layout-tables",
  run(ctx) {
    const out: Proposal[] = [];
    for (const t of ctx.doc.tables) {
      if (getAttr(t, "role")) continue;
      const hasHeaders = ctx.doc.tags.some(
        (x) =>
          x.name === "th" &&
          x.start >= t.end &&
          (t.closeStart === undefined || x.start < t.closeStart),
      );
      if (hasHeaders) continue;
      out.push(
        propose(
          "A11Y-004",
          { start: t.start, end: t.end },
          'This table is used for layout but is not marked as such, so screen readers may announce it as data. Add role="presentation".',
          {
            evidence: { wcag: "A", criterion: "1.3.1" },
            fixes: [
              {
                start: t.start + 6,
                end: t.start + 6,
                replacement: ' role="presentation"',
                reason: "Mark the layout table as presentation only.",
                risk: "low",
              },
            ],
          },
        ),
      );
    }
    return out;
  },
};

// ---- contrast and font size ----

function parentIndexes(tags: readonly Tag[]): number[] {
  const parents: number[] = [];
  const stack: number[] = [];
  tags.forEach((t, i) => {
    while (stack.length > 0) {
      const top = tags[stack[stack.length - 1] as number] as Tag;
      if (top.closeEnd === undefined || top.closeEnd <= t.start) stack.pop();
      else break;
    }
    parents.push(stack.length > 0 ? (stack[stack.length - 1] as number) : -1);
    if (t.closeEnd !== undefined) stack.push(i);
  });
  return parents;
}

function styleOf(tag: Tag): Map<string, string> {
  const map = new Map<string, string>();
  const raw = getAttr(tag, "style")?.value ?? "";
  for (const decl of raw.split(";")) {
    const i = decl.indexOf(":");
    if (i < 0) continue;
    map.set(decl.slice(0, i).trim().toLowerCase(), decl.slice(i + 1).trim());
  }
  return map;
}

type Bg = { kind: "color"; rgb: Rgb; raw: string } | { kind: "unknown" } | null;

function explicitBackground(tag: Tag, style: Map<string, string>): Bg {
  const bgColor = style.get("background-color");
  const shorthand = style.get("background");
  const image = style.get("background-image");
  const attr = getAttr(tag, "bgcolor")?.value ?? undefined;
  if (image && !/^none$/i.test(image)) return { kind: "unknown" };
  const candidate = bgColor ?? shorthand ?? attr;
  if (candidate === undefined) return null;
  if (shorthand && /url\(/i.test(shorthand)) return { kind: "unknown" };
  const rgb = parseColor(candidate) ?? parseShorthandColor(candidate);
  return rgb ? { kind: "color", rgb, raw: candidate } : { kind: "unknown" };
}

function parseShorthandColor(value: string): Rgb | null {
  for (const part of value.split(/\s+(?![^(]*\))/)) {
    const c = parseColor(part);
    if (c) return c;
  }
  return null;
}

function px(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const m = /^([\d.]+)\s*(px|pt)$/i.exec(value.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2]?.toLowerCase() === "pt" ? n * (4 / 3) : n;
}

function isHiddenStyle(style: Map<string, string>): boolean {
  if (/none/i.test(style.get("display") ?? "")) return true;
  if (/hidden/i.test(style.get("visibility") ?? "")) return true;
  if (/all/i.test(style.get("mso-hide") ?? "")) return true;
  if (px(style.get("font-size")) === 0) return true;
  if (/^0(px)?$/i.test((style.get("max-height") ?? "").trim())) return true;
  return /^0(\.0+)?$/.test((style.get("opacity") ?? "").trim());
}

function hasText(ctx: CheckContext, tag: Tag): boolean {
  if (tag.closeStart === undefined) return false;
  return ctx.doc.textBlocks.some((b) => b.start >= tag.end && b.end <= (tag.closeStart as number));
}

export const textLegibilityCheck: Check = {
  name: "a11y-legibility",
  run(ctx) {
    const out: Proposal[] = [];
    const tags = ctx.doc.tags;
    const parents = parentIndexes(tags);
    const styles = tags.map(styleOf);
    const hidden = (i: number): boolean => {
      for (let j = i; j >= 0; j = parents[j] as number)
        if (isHiddenStyle(styles[j] as Map<string, string>)) return true;
      return false;
    };
    const flaggedSize = new Set<number>();

    tags.forEach((tag, i) => {
      const style = styles[i] as Map<string, string>;
      if (!hasText(ctx, tag) || hidden(i)) return;
      const span = { start: tag.start, end: tag.end };

      // font size: warn below the brand's minimum for body text; skip if an ancestor already warned
      const minFont = ctx.brand.accessibility.minFontPx;
      const size = px(style.get("font-size"));
      if (size !== undefined && size > 0 && size < minFont) {
        let ancestorFlagged = false;
        for (let j = parents[i] as number; j >= 0; j = parents[j] as number)
          if (flaggedSize.has(j)) ancestorFlagged = true;
        if (!ancestorFlagged) {
          flaggedSize.add(i);
          out.push(
            propose(
              "A11Y-005",
              span,
              `This text is ${Math.round(size * 10) / 10}px, which is hard to read on a phone. Use at least ${minFont}px for body text.`,
              { evidence: { wcag: "AA", kind: "font-size", size, text: `font-size ${size}px` } },
            ),
          );
        }
      }

      // contrast: both colors explicit, otherwise skip
      const fgRaw = style.get("color");
      const fg = fgRaw ? parseColor(fgRaw) : null;
      if (!fg || !fgRaw) return;
      let bg: Bg = null;
      for (let j = i; j >= 0; j = parents[j] as number) {
        bg = explicitBackground(tags[j] as Tag, styles[j] as Map<string, string>);
        if (bg) break;
      }
      if (!bg || bg.kind !== "color") return;
      const ratio = contrastRatio(fg, bg.rgb);
      let fontPx: number | undefined;
      for (let j = i; j >= 0 && fontPx === undefined; j = parents[j] as number)
        fontPx = px((styles[j] as Map<string, string>).get("font-size"));
      const weight = style.get("font-weight") ?? "";
      const bold = /^(bold|bolder)$/i.test(weight) || Number(weight) >= 600;
      const large = (fontPx ?? 0) >= 24 || ((fontPx ?? 0) >= 18.66 && bold);
      const required = large
        ? ctx.brand.accessibility.contrastLarge
        : ctx.brand.accessibility.contrastNormal;
      if (ratio < required) {
        out.push(
          propose(
            "A11Y-005",
            span,
            `The text color ${fgRaw} on ${bg.raw} has a contrast of ${ratio.toFixed(1)}:1; it should be at least ${required}:1 to be easy to read.`,
            {
              evidence: {
                wcag: "AA",
                kind: "contrast",
                ratio: Math.round(ratio * 100) / 100,
                required,
                foreground: fgRaw,
                background: bg.raw,
                text: `contrast ${fgRaw} on ${bg.raw}`,
              },
            },
          ),
        );
      }
    });
    return out;
  },
};
