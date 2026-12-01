import type { Span } from "../schema/index.js";
import { RULE_CATALOG } from "./catalog.js";
import type { FixDraft, Proposal } from "./types.js";

/** cyrb53: a small, fast, deterministic string hash (no dependencies, same result everywhere). */
function cyrb53(str: string, seed = 0): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/** Stable id from the parts: the same rule, span and text always give the same id. */
export function stableId(...parts: Array<string | number>): string {
  return cyrb53(parts.join("\u0001")).toString(16).padStart(14, "0");
}

interface ProposeOptions {
  severity?: Proposal["severity"];
  evidence?: Record<string, unknown>;
  fixes?: FixDraft[];
}

/** Build a proposal for a catalog rule; severity defaults to the catalog's. */
export function propose(
  ruleId: string,
  span: Span,
  message: string,
  options: ProposeOptions = {},
): Proposal {
  const info = RULE_CATALOG[ruleId];
  if (!info) throw new Error(`Unknown rule id ${ruleId}`);
  const p: Proposal = {
    ruleId,
    severity: options.severity ?? info.severity,
    span,
    message,
  };
  if (options.evidence) p.evidence = options.evidence;
  if (options.fixes && options.fixes.length > 0) p.fixes = options.fixes;
  return p;
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A case-insensitive, global regex for a literal phrase from a brand file (never a pattern). It
 * matches whole words in any script; an empty phrase matches nothing.
 */
export function phraseRegex(phrase: string): RegExp {
  const p = phrase.trim();
  if (p === "") return /(?!)/g;
  const word = /[\p{L}\p{N}_]/u;
  const left = word.test(p[0] as string) ? "(?<![\\p{L}\\p{N}_])" : "";
  const right = word.test(p[p.length - 1] as string) ? "(?![\\p{L}\\p{N}_])" : "";
  return new RegExp(`${left}${escapeRegExp(p)}${right}`, "giu");
}

/**
 * Whether [start, end) lies inside one of `sorted` (regions in order that never overlap), found by
 * a search instead of a scan, so it stays fast with tens of thousands of regions.
 */
export function insideAny(
  sorted: ReadonlyArray<{ start: number; end: number }>,
  start: number,
  end: number,
): boolean {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] as { end: number }).end > start) hi = mid;
    else lo = mid + 1;
  }
  const r = sorted[lo];
  return r !== undefined && start >= r.start && end <= r.end;
}
