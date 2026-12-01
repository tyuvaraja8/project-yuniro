import type { LinkNode } from "../parser/parse.js";
import type { ProtectedRegion } from "../parser/protected.js";
import type { LinkResult } from "../schema/index.js";
import type { CheckContext } from "./types.js";
import { parseHttpUrl, type ParsedUrl } from "./url.js";

const UNRESOLVED = "\u0000";

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const NUMERIC: Record<number, string> = { 34: '"', 38: "&", 39: "'", 60: "<", 62: ">" };

/** The URL as a browser sees it: HTML entities in the href decoded. Link results use this key. */
export function decodeEntities(s: string): string {
  return s.replace(/&(?:([a-z]+)|#(\d+)|#x([0-9a-f]+));/gi, (m, name, dec, hex) => {
    if (name !== undefined) return NAMED[name.toLowerCase()] ?? m;
    const code = dec !== undefined ? Number(dec) : parseInt(hex as string, 16);
    return NUMERIC[code] ?? m;
  });
}

export type LinkKind = "exempt" | "anchor" | "placeholder" | "http" | "other";

/** Everything the link and UTM rules need to know about one `<a href>`. */
export interface LinkInfo {
  link: LinkNode;
  kind: LinkKind;
  raw: string;
  /** Leading and trailing whitespace lengths inside the href value. */
  lead: number;
  trail: number;
  trimmed: string;
  /** Offsets of the trimmed value in the original html. */
  start: number;
  end: number;
  /** Protected regions (tokens, AMPscript) inside the trimmed value. */
  regions: ProtectedRegion[];
  tokenized: boolean;
  /** True when a token could not be replaced with a brand sample value. */
  unresolved: boolean;
  /** The trimmed value with sample values substituted (the string link results are keyed by). */
  effective: string;
  url: ParsedUrl | null;
  hostUnknown: boolean;
  /** Result for this link, if one was supplied. */
  result: LinkResult | undefined;
  /** Original offset of an index in `effective`, or null if a token sits before it. */
  originalOffset(index: number): number | null;
}

function sampleFor(ctx: CheckContext, region: ProtectedRegion): string | undefined {
  if ((region.kind !== "token" && region.kind !== "system") || !region.name) return undefined;
  const name = region.name.toLowerCase();
  const hit = Object.entries(ctx.brand.tokenSampleValues).find(([k]) => k.toLowerCase() === name);
  return hit?.[1];
}

function classify(ctx: CheckContext, trimmed: string, regions: ProtectedRegion[]): LinkKind {
  const html = ctx.doc.html;
  const lower = trimmed.toLowerCase();
  if (trimmed === "") return "placeholder";
  if (trimmed === "#") return "placeholder";
  if (trimmed.startsWith("#")) return "anchor";
  if (/^javascript:/i.test(trimmed)) return "placeholder";
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed)?.[1]?.toLowerCase();
  if (scheme && ctx.profile.exemptSchemes.includes(scheme)) return "exempt";

  if (regions.length > 0) {
    const r = regions[0] as ProtectedRegion;
    const startsWithRegion = html.slice(r.start, r.end) === trimmed.slice(0, r.end - r.start);
    if (startsWithRegion) {
      if (r.kind === "system" && r.end - r.start === trimmed.length) return "exempt";
      if (r.kind === "inlineAmp") {
        const fn = /^%%=\s*([A-Za-z_]+)\s*\(/.exec(html.slice(r.start, r.end))?.[1]?.toLowerCase();
        if (fn && ctx.profile.redirectFunctions.includes(fn)) return "exempt";
      }
    }
  }

  const bare = lower.replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const placeholders = ctx.profile.placeholderHrefs;
  if (placeholders.includes(lower)) return "placeholder";
  if (placeholders.includes(bare) && !/[/?#]/.test(bare)) return "placeholder";
  return "other";
}

const linkInfoCache = new WeakMap<CheckContext, LinkInfo[]>();

/**
 * Everything the link and UTM rules need to know about each link, worked out once per run (a dozen
 * rules ask for it, and an email can hold tens of thousands of links).
 */
export function linkInfos(ctx: CheckContext): LinkInfo[] {
  const known = linkInfoCache.get(ctx);
  if (known) return known;
  const infos = computeLinkInfos(ctx);
  linkInfoCache.set(ctx, infos);
  return infos;
}

function computeLinkInfos(ctx: CheckContext): LinkInfo[] {
  const html = ctx.doc.html;
  return ctx.doc.links.map((link): LinkInfo => {
    const raw = link.href.value ?? "";
    const lead = raw.length - raw.trimStart().length;
    const trail = raw.trim() === "" ? 0 : raw.length - raw.trimEnd().length;
    const trimmed = raw.trim();
    const start = link.href.valueStart + lead;
    const end = link.href.valueEnd - trail;
    const regions = ctx.doc.regions.filter(
      (r) => r.start < end && r.end > start && r.start >= start,
    );

    let kind = classify(ctx, trimmed, regions);

    // effective string: tokens replaced by brand sample values, or a sentinel when unknown
    let effective = "";
    const regionIndexes: number[] = [];
    let at = start;
    for (const r of regions) {
      effective += html.slice(at, r.start);
      regionIndexes.push(effective.length);
      effective += sampleFor(ctx, r) ?? UNRESOLVED;
      at = r.end;
    }
    effective += html.slice(at, end);

    const url = kind === "other" ? parseHttpUrl(effective) : null;
    if (kind === "other" && url) kind = "http";
    const decoded = decodeEntities(effective);
    let result =
      ctx.links.get(decoded) ??
      ctx.links.get(effective) ??
      ctx.links.get(decodeEntities(trimmed)) ??
      ctx.links.get(trimmed);
    if (!result && url) {
      // After fixes the href text may differ from the one that was checked. Keep the original
      // result only when the destination (scheme, host, path) is unchanged, so a fix that only
      // touched the query string or whitespace never makes a broken link look unchecked.
      const key = ctx.originalLinkKeys?.get(link.href.valueStart);
      const original = key !== undefined ? parseHttpUrl(decodeEntities(key)) : null;
      if (
        key !== undefined &&
        original &&
        original.scheme === url.scheme &&
        original.host === url.host &&
        original.path === url.path
      ) {
        result = ctx.links.get(decodeEntities(key)) ?? ctx.links.get(key);
      }
    }
    return {
      link,
      kind,
      raw,
      lead,
      trail,
      trimmed,
      start,
      end,
      regions,
      tokenized: regions.length > 0,
      unresolved: effective.includes(UNRESOLVED),
      effective,
      url,
      hostUnknown: url ? url.host.includes(UNRESOLVED) : false,
      result,
      originalOffset(index) {
        if (regionIndexes.some((i) => i < index)) return null;
        return start + index;
      },
    };
  });
}
