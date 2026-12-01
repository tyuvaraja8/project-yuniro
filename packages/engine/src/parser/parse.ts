import { Parser } from "htmlparser2";
import type { PlatformProfile } from "../profiles/types.js";
import type { Span as SchemaSpan } from "../schema/index.js";
import { findProtectedRegions, maskRegions, type ProtectedRegion } from "./protected.js";

/**
 * Tolerant, position-preserving parser (SPEC section 7). It never throws and never rewrites the
 * HTML: protected regions are masked to equal-length placeholders, htmlparser2 reads the masked
 * copy, and every offset in the result points into the ORIGINAL string (UTF-16 code units,
 * `end` exclusive).
 */

type Span = SchemaSpan;

export interface Attr {
  /** Lowercase attribute name. */
  name: string;
  /** Whole attribute, from the first character of the name to the end of the value/closing quote. */
  start: number;
  end: number;
  /** Raw value text exactly as written (tokens and whitespace intact); null for a valueless attribute. */
  value: string | null;
  /** Span of the value without quotes. Equal to each other when there is no value. */
  valueStart: number;
  valueEnd: number;
  quote: '"' | "'" | "" | null;
}

export interface Tag {
  name: string;
  /** The opening tag, `<` through `>`. */
  start: number;
  end: number;
  attrs: Attr[];
  /** Explicit closing tag `</name>`; absent for void elements and implied closes. */
  closeStart?: number;
  closeEnd?: number;
}

export interface LinkNode {
  tag: Tag;
  href: Attr;
  /** Element extent: opening tag through closing tag (or the opening tag when never closed). */
  start: number;
  end: number;
  /** Text between the opening and closing tag; null when the link is never closed. */
  content: Span | null;
  /** Visible text with tags removed and whitespace collapsed. */
  text: string;
}

export interface ImageNode {
  tag: Tag;
  src?: Attr;
  /** undefined = no alt attribute at all; value "" = intentionally empty alt. */
  alt?: Attr;
  width?: string;
  height?: string;
}

export interface HeadingNode {
  tag: Tag;
  level: number;
  content: Span | null;
  text: string;
}

export interface TextBlock extends Span {
  /** Visible text: tokens kept as written; AMPscript blocks and mso conditionals removed. */
  text: string;
}

export interface ParseIssue {
  kind: "unparsed-tail";
  /** Offset where the parser stopped seeing markup (for example an unterminated tag). */
  start: number;
}

export interface ParsedDocument {
  html: string;
  masked: string;
  regions: ProtectedRegion[];
  tags: Tag[];
  links: LinkNode[];
  images: ImageNode[];
  headings: HeadingNode[];
  tables: Tag[];
  htmlLang?: Attr;
  textBlocks: TextBlock[];
  comments: Span[];
  issues: ParseIssue[];
}

export function getAttr(tag: Tag, name: string): Attr | undefined {
  return tag.attrs.find((a) => a.name === name);
}

const WS = /\s/;
const RAW_TEXT = new Set(["script", "style"]);

/** Scan the attributes of one opening tag. `masked` hides tokens; values come from `html`. */
function scanAttrs(html: string, masked: string, start: number, end: number): Attr[] {
  const attrs: Attr[] = [];
  const ch = (i: number): string => masked[i] ?? "";
  let i = start + 1;
  while (i < end && !WS.test(ch(i)) && ch(i) !== ">" && ch(i) !== "/") i++;
  while (i < end) {
    const c = ch(i);
    if (WS.test(c) || c === "/" || c === ">") {
      i++;
      continue;
    }
    const nameStart = i;
    while (i < end && !WS.test(ch(i)) && ch(i) !== "=" && ch(i) !== ">" && ch(i) !== "/") i++;
    if (i === nameStart) {
      i++; // stray "=" with no name
      continue;
    }
    const name = html.slice(nameStart, i).toLowerCase();
    let j = i;
    while (j < end && WS.test(ch(j))) j++;
    if (j >= end || ch(j) !== "=") {
      attrs.push({
        name,
        start: nameStart,
        end: i,
        value: null,
        valueStart: i,
        valueEnd: i,
        quote: null,
      });
      continue;
    }
    j++;
    while (j < end && WS.test(ch(j))) j++;
    const q = ch(j);
    if (q === '"' || q === "'") {
      let k = j + 1;
      while (k < end && ch(k) !== q) k++;
      const closed = k < end;
      const valueEnd = closed ? k : end - (ch(end - 1) === ">" ? 1 : 0);
      attrs.push({
        name,
        start: nameStart,
        end: closed ? k + 1 : valueEnd,
        value: html.slice(j + 1, valueEnd),
        valueStart: j + 1,
        valueEnd,
        quote: q,
      });
      i = closed ? k + 1 : end;
    } else {
      let k = j;
      while (k < end && !WS.test(ch(k)) && ch(k) !== ">") k++;
      attrs.push({
        name,
        start: nameStart,
        end: k,
        value: html.slice(j, k),
        valueStart: j,
        valueEnd: k,
        quote: "",
      });
      i = k;
    }
  }
  return attrs;
}

function collapse(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

export function parse(html: string, profile: PlatformProfile): ParsedDocument {
  const regions = findProtectedRegions(html, profile);
  const masked = maskRegions(html, regions);

  const tags: Tag[] = [];
  const comments: Span[] = [];
  const runs: Span[] = [];
  const stack: number[] = [];
  let covered = 0;
  let inRaw = 0;

  const cover = (end: number) => {
    if (end > covered) covered = end;
  };

  const parser: Parser = new Parser(
    {
      onopentag(name) {
        const start = parser.startIndex;
        const end = parser.endIndex + 1;
        tags.push({ name, start, end, attrs: scanAttrs(html, masked, start, end) });
        stack.push(tags.length - 1);
        if (RAW_TEXT.has(name)) inRaw++;
        cover(end);
      },
      onclosetag(_name, implied) {
        const idx = stack.pop();
        if (idx === undefined) return;
        const tag = tags[idx] as Tag;
        if (RAW_TEXT.has(tag.name) && inRaw > 0) inRaw--;
        // Foreign content (svg, math) can report a self-closed tag as a non-implied close at the
        // tag's own start; only a close that really comes after the opening tag counts.
        if (!implied && parser.startIndex >= tag.end) {
          tag.closeStart = parser.startIndex;
          tag.closeEnd = parser.endIndex + 1;
          cover(tag.closeEnd);
        }
      },
      ontext() {
        const start = parser.startIndex;
        const end = parser.endIndex + 1;
        cover(end);
        if (inRaw > 0) return;
        const last = runs[runs.length - 1];
        if (last && last.end === start) last.end = end;
        else runs.push({ start, end });
      },
      oncomment() {
        const span = { start: parser.startIndex, end: parser.endIndex + 1 };
        comments.push(span);
        cover(span.end);
      },
      onprocessinginstruction() {
        cover(parser.endIndex + 1);
      },
    },
    { decodeEntities: false },
  );
  parser.write(masked);
  parser.end();

  /** The first index whose item satisfies `ok`, for a list where `ok` turns true and stays true. */
  const firstWhere = <T>(items: readonly T[], ok: (item: T) => boolean): number => {
    let lo = 0;
    let hi = items.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (ok(items[mid] as T)) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  };

  const hiddenKinds = new Set(["ampBlock", "mso"]);
  const visibleText = (start: number, end: number): string => {
    let out = "";
    let at = start;
    // regions are in order and never overlap: start at the first that ends after `start`
    for (let i = firstWhere(regions, (r) => r.end > start); i < regions.length; i++) {
      const r = regions[i] as ProtectedRegion;
      if (r.start >= end) break;
      if (r.end <= start) continue;
      if (!hiddenKinds.has(r.kind)) continue;
      out += html.slice(at, Math.max(at, r.start));
      at = Math.max(at, Math.min(r.end, end));
    }
    return out + html.slice(at, end);
  };

  const textIn = (content: Span): string => {
    // text runs are in order and never overlap: take the ones inside the content
    const parts: string[] = [];
    for (let i = firstWhere(runs, (r) => r.start >= content.start); i < runs.length; i++) {
      const r = runs[i] as { start: number; end: number };
      if (r.start >= content.end) break;
      if (r.end <= content.end) parts.push(visibleText(r.start, r.end));
    }
    return collapse(parts.join(""));
  };

  const contentOf = (t: Tag): Span | null =>
    t.closeStart !== undefined ? { start: t.end, end: t.closeStart } : null;

  const links: LinkNode[] = [];
  const images: ImageNode[] = [];
  const headings: HeadingNode[] = [];
  const tables: Tag[] = [];
  let htmlLang: Attr | undefined;

  for (const t of tags) {
    if (t.name === "a") {
      const href = getAttr(t, "href");
      if (href) {
        const content = contentOf(t);
        links.push({
          tag: t,
          href,
          start: t.start,
          end: t.closeEnd ?? t.end,
          content,
          text: content ? textIn(content) : "",
        });
      }
    } else if (t.name === "img") {
      const node: ImageNode = { tag: t };
      const src = getAttr(t, "src");
      const alt = getAttr(t, "alt");
      const width = getAttr(t, "width")?.value;
      const height = getAttr(t, "height")?.value;
      if (src) node.src = src;
      if (alt) node.alt = alt;
      if (width != null) node.width = width;
      if (height != null) node.height = height;
      images.push(node);
    } else if (/^h[1-6]$/.test(t.name)) {
      const content = contentOf(t);
      headings.push({
        tag: t,
        level: Number(t.name[1]),
        content,
        text: content ? textIn(content) : "",
      });
    } else if (t.name === "table") {
      tables.push(t);
    } else if (t.name === "html" && htmlLang === undefined) {
      htmlLang = getAttr(t, "lang");
    }
  }

  const textBlocks: TextBlock[] = [];
  for (const r of runs) {
    const text = collapse(visibleText(r.start, r.end));
    if (text !== "") textBlocks.push({ start: r.start, end: r.end, text });
  }

  const issues: ParseIssue[] = [];
  if (html.slice(covered).trim() !== "") issues.push({ kind: "unparsed-tail", start: covered });

  const doc: ParsedDocument = {
    html,
    masked,
    regions,
    tags,
    links,
    images,
    headings,
    tables,
    textBlocks,
    comments,
    issues,
  };
  if (htmlLang) doc.htmlLang = htmlLang;
  return doc;
}
