import type { Tag } from "../parser/parse.js";
import { getAttr } from "../parser/parse.js";
import { blend, contrastRatio, parseColor, type Rgb, type Rgba } from "./color.js";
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

/** Is this link text one of the vague phrases the check flags ("click here", "read more", ...)? */
export function isVagueLinkText(text: string): boolean {
  const norm = text
    .toLowerCase()
    .replace(/[\s.!›»>]+$/g, "")
    .trim();
  return norm !== "" && VAGUE.has(norm);
}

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
    // where every <th> starts, in order, so each table is answered by a search and not a scan
    const headerStarts = ctx.doc.tags.filter((x) => x.name === "th").map((x) => x.start);
    const anyHeaderIn = (from: number, to: number | undefined): boolean => {
      let lo = 0;
      let hi = headerStarts.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if ((headerStarts[mid] as number) >= from) hi = mid;
        else lo = mid + 1;
      }
      const first = headerStarts[lo];
      return first !== undefined && (to === undefined || first < to);
    };
    for (const t of ctx.doc.tables) {
      if (getAttr(t, "role")) continue;
      if (anyHeaderIn(t.end, t.closeStart)) continue;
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

function parseShorthandColor(value: string): Rgba | null {
  for (const part of value.split(/\s+(?![^(]*\))/)) {
    const c = parseColor(part);
    if (c) return c;
  }
  return null;
}

/**
 * The background this element sets itself: a solid color, "unknown" when it cannot be known
 * (image, gradient, translucent, token, variable), or null when it sets none (including a fully
 * transparent one, so the search carries on outward).
 */
function explicitBackground(tag: Tag, style: Map<string, string>): Bg {
  const bgColor = style.get("background-color");
  const shorthand = style.get("background");
  const image = style.get("background-image");
  const attr = getAttr(tag, "bgcolor")?.value ?? undefined;
  if (image && !/^none$/i.test(image)) return { kind: "unknown" };
  if (getAttr(tag, "background")?.value) return { kind: "unknown" }; // <td background="..."> is an image
  if ([bgColor, shorthand].some((v) => v !== undefined && /url\(|gradient\(/i.test(v))) {
    return { kind: "unknown" };
  }
  const candidate = bgColor ?? shorthand ?? attr;
  if (candidate === undefined) return null;
  const color = parseColor(candidate) ?? parseShorthandColor(candidate);
  if (!color) return { kind: "unknown" };
  if (color.a === 0) return null;
  if (color.a < 1) return { kind: "unknown" };
  return { kind: "color", rgb: color, raw: candidate };
}

const KEYWORD_PX: Record<string, number> = {
  "xx-small": 9,
  "x-small": 10,
  small: 13,
  medium: 16,
  large: 18,
  "x-large": 24,
  "xx-large": 32,
};
const HEADING_EM: Record<string, number> = { h1: 2, h2: 1.5, h3: 1.17, h4: 1, h5: 0.83, h6: 0.67 };
const BOLD_TAGS = new Set(["b", "strong", "th", "h1", "h2", "h3", "h4", "h5", "h6"]);

/** A font-size declaration in pixels, given the size it inherits; undefined if it says nothing usable. */
function fontSizePx(raw: string | undefined, inherited: number): number | undefined {
  if (!raw) return undefined;
  const v = raw
    .trim()
    .toLowerCase()
    .replace(/\s*!important$/, "");
  if (v === "0") return 0;
  const keyword = KEYWORD_PX[v];
  if (keyword !== undefined) return keyword;
  const m = /^(\d*\.?\d+)\s*(px|pt|em|rem|%)$/.exec(v);
  if (!m) return undefined;
  const n = Number(m[1]);
  switch (m[2]) {
    case "px":
      return n;
    case "pt":
      return n * (4 / 3);
    case "em":
      return n * inherited;
    case "rem":
      return n * 16;
    default:
      return (n / 100) * inherited;
  }
}

function isHiddenStyle(style: Map<string, string>): boolean {
  if (/none/i.test(style.get("display") ?? "")) return true;
  if (/hidden/i.test(style.get("visibility") ?? "")) return true;
  if (/all/i.test(style.get("mso-hide") ?? "")) return true;
  if (fontSizePx(style.get("font-size"), 16) === 0) return true;
  if (/^0(px)?$/i.test((style.get("max-height") ?? "").trim())) return true;
  return /^0(\.0+)?$/.test((style.get("opacity") ?? "").trim());
}

/** The elements that hold text directly (not only through a child), found in one pass. */
function textOwners(ctx: CheckContext): Set<number> {
  const tags = ctx.doc.tags;
  const owners = new Set<number>();
  const stack: number[] = [];
  let next = 0;
  const closedBefore = (index: number, pos: number): boolean =>
    ((tags[index] as Tag).closeEnd ?? 0) <= pos;
  for (const block of ctx.doc.textBlocks) {
    while (next < tags.length && (tags[next] as Tag).start < block.start) {
      const t = tags[next] as Tag;
      while (stack.length > 0 && closedBefore(stack[stack.length - 1] as number, t.start))
        stack.pop();
      if (t.closeEnd !== undefined) stack.push(next);
      next += 1;
    }
    while (stack.length > 0 && closedBefore(stack[stack.length - 1] as number, block.start))
      stack.pop();
    const top = stack[stack.length - 1];
    if (top !== undefined) {
      const close = (tags[top] as Tag).closeStart;
      if (close !== undefined && block.end <= close) owners.add(top);
    }
  }
  return owners;
}

export const textLegibilityCheck: Check = {
  name: "a11y-legibility",
  run(ctx) {
    const out: Proposal[] = [];
    const tags = ctx.doc.tags;
    const parents = parentIndexes(tags);
    const styles = tags.map(styleOf);
    const { minFontPx, contrastNormal, contrastLarge } = ctx.brand.accessibility;

    const hidden = (i: number): boolean => {
      for (let j = i; j >= 0; j = parents[j] as number)
        if (isHiddenStyle(styles[j] as Map<string, string>)) return true;
      return false;
    };
    const seeThrough = (i: number): boolean => {
      for (let j = i; j >= 0; j = parents[j] as number) {
        const o = Number((styles[j] as Map<string, string>).get("opacity"));
        if (Number.isFinite(o) && o > 0 && o < 1) return true;
      }
      return false;
    };

    // the size each element ends up with, from its own declaration, its parent, or the default
    const sizeCache = new Map<number, number>();
    const sizeOf = (i: number): number => {
      const cached = sizeCache.get(i);
      if (cached !== undefined) return cached;
      const parent = parents[i] as number;
      const inherited = parent >= 0 ? sizeOf(parent) : 16;
      const tag = tags[i] as Tag;
      const declared = fontSizePx((styles[i] as Map<string, string>).get("font-size"), inherited);
      const value = declared ?? inherited * (HEADING_EM[tag.name] ?? 1);
      sizeCache.set(i, value);
      return value;
    };
    const isBold = (i: number): boolean => {
      for (let j = i; j >= 0; j = parents[j] as number) {
        const weight = (styles[j] as Map<string, string>).get("font-weight")?.trim().toLowerCase();
        if (weight) return /^(bold|bolder)$/.test(weight) || Number(weight) >= 600;
        if (BOLD_TAGS.has((tags[j] as Tag).name)) return true;
      }
      return false;
    };

    /** The text color in force and the element that sets it. Links keep the browser's own color. */
    const foreground = (i: number): { index: number; color: Rgba; raw: string } | null => {
      for (let j = i; j >= 0; j = parents[j] as number) {
        const tag = tags[j] as Tag;
        const style = styles[j] as Map<string, string>;
        const own =
          style.get("color") ?? (tag.name === "font" ? getAttr(tag, "color")?.value : undefined);
        if (own !== undefined && own !== null) {
          if (own.trim().toLowerCase() === "inherit") continue;
          const color = parseColor(own);
          return color ? { index: j, color, raw: own } : null;
        }
        if (tag.name === "a") return null;
      }
      return null;
    };
    const background = (i: number): Bg => {
      for (let j = i; j >= 0; j = parents[j] as number) {
        const bg = explicitBackground(tags[j] as Tag, styles[j] as Map<string, string>);
        if (bg) return bg;
      }
      return null;
    };

    const flaggedSize = new Set<number>();
    const flaggedContrast = new Set<string>();
    const spanOf = (i: number) => ({ start: (tags[i] as Tag).start, end: (tags[i] as Tag).end });

    for (const i of [...textOwners(ctx)].sort((a, b) => a - b)) {
      if (hidden(i)) continue;
      const size = sizeOf(i);

      // font size: report once, at the element that declares the size the text ends up with
      let declaring: number | undefined;
      for (let j = i; j >= 0 && declaring === undefined; j = parents[j] as number) {
        if (fontSizePx((styles[j] as Map<string, string>).get("font-size"), 16) !== undefined)
          declaring = j;
      }
      if (declaring !== undefined && size > 0 && size < minFontPx && !flaggedSize.has(declaring)) {
        flaggedSize.add(declaring);
        out.push(
          propose(
            "A11Y-005",
            spanOf(declaring),
            `This text is ${Math.round(size * 10) / 10}px, which is hard to read on a phone. Use at least ${minFontPx}px for body text.`,
            { evidence: { wcag: "AA", kind: "font-size", size, text: `font-size ${size}px` } },
          ),
        );
      }

      // contrast: both colors must be known, and nothing may make the text see-through
      if (seeThrough(i)) continue;
      const fg = foreground(i);
      if (!fg) continue;
      const bg = background(i);
      if (!bg || bg.kind !== "color") continue;
      const text = fg.color.a < 1 ? blend(fg.color, bg.rgb) : fg.color;
      const ratio = contrastRatio(text, bg.rgb);
      const large = size >= 24 || (size >= 18.66 && isBold(i));
      const required = large ? contrastLarge : contrastNormal;
      const key = `${fg.index}|${bg.raw}|${required}`;
      if (ratio < required && !flaggedContrast.has(key)) {
        flaggedContrast.add(key);
        out.push(
          propose(
            "A11Y-005",
            spanOf(fg.index),
            `The text color ${fg.raw} on ${bg.raw} has a contrast of ${ratio.toFixed(1)}:1; it should be at least ${required}:1 to be easy to read.`,
            {
              evidence: {
                wcag: "AA",
                criterion: "1.4.3",
                kind: "contrast",
                ratio: Math.round(ratio * 100) / 100,
                required,
                foreground: fg.raw,
                background: bg.raw,
                text: `contrast ${fg.raw} on ${bg.raw}`,
              },
            },
          ),
        );
      }
    }
    return out;
  },
};
