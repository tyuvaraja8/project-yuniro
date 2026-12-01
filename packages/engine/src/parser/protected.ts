import type { PlatformProfile } from "../profiles/types.js";

/**
 * Protected regions are text no fix may edit (SPEC section 7). All offsets are indices into the
 * ORIGINAL string (UTF-16 code units, like String.prototype.slice); `end` is exclusive.
 */
export type RegionKind = "ampBlock" | "inlineAmp" | "token" | "system" | "mso";

export interface ProtectedRegion {
  kind: RegionKind;
  start: number;
  end: number;
  /** false when the closing delimiter is missing (TOK-002 reads this). */
  closed: boolean;
  /** Token name for `token` and `system` regions. */
  name?: string;
}

export const MASK_CHAR = "_";

const MSO_OPEN = /<!--\[if\b[^\]]*\]>/gi;
const MSO_CLOSE = /<!\[endif\]-->/gi;
const REVEALED_OPENER_TAIL = "<!-->";
const REVEALED_CLOSER = "<!--<![endif]-->";
const TOKEN = /%%([A-Za-z_][A-Za-z0-9_]*)%%/y;

const TOKEN_AHEAD = /^[A-Za-z_][A-Za-z0-9_]*%%/;

/**
 * Where an UNCLOSED `%%[` or `%%=` stops: the end of its line or the first angle bracket,
 * whichever comes first, leaving a quote that directly precedes `>` outside so a surrounding attribute still closes.
 */
function unclosedEnd(html: string, from: number): number {
  let end = from + 3;
  while (end < html.length && !"\r\n<>".includes(html[end] as string)) end++;
  if (html[end] === ">" && end > from + 3 && (html[end - 1] === '"' || html[end - 1] === "'"))
    end--;
  return end;
}

/**
 * First closing delimiter at or after `from`. For inline AMPscript, an `=%%` that is really the
 * `=` of a following token (`?k=%%_subscriberkey%%`) is not a closer: otherwise one unclosed
 * `%%=` would swallow the rest of the email (and with it the unsubscribe link).
 */
function findCloser(
  html: string,
  closer: string,
  from: number,
  isBlock: boolean,
  exhausted: Map<string, number>,
): number {
  // once a search from some point found no closer, a search from any later point cannot either
  const dead = exhausted.get(closer);
  if (dead !== undefined && from >= dead) return -1;
  let at = html.indexOf(closer, from);
  while (
    !isBlock &&
    at !== -1 &&
    html[at - 1] !== ")" &&
    TOKEN_AHEAD.test(html.slice(at + closer.length, at + closer.length + 80))
  ) {
    at = html.indexOf(closer, at + 1);
  }
  if (at === -1) exhausted.set(closer, Math.min(from, exhausted.get(closer) ?? from));
  return at;
}

function findMsoRegions(html: string): ProtectedRegion[] {
  const out: ProtectedRegion[] = [];
  MSO_OPEN.lastIndex = 0;
  let noCloseFrom = Infinity; // an opener from here on has no closer after it
  let m: RegExpExecArray | null;
  while ((m = MSO_OPEN.exec(html)) !== null) {
    const start = m.index;
    const afterOpen = start + m[0].length;
    if (html.startsWith(REVEALED_OPENER_TAIL, afterOpen)) {
      // `<!--[if !mso]><!-->`: only the opener comment is protected; content after it is visible.
      out.push({ kind: "mso", start, end: afterOpen + REVEALED_OPENER_TAIL.length, closed: true });
      MSO_OPEN.lastIndex = afterOpen + REVEALED_OPENER_TAIL.length;
      continue;
    }
    if (afterOpen >= noCloseFrom) continue;
    MSO_CLOSE.lastIndex = afterOpen;
    const close = MSO_CLOSE.exec(html);
    if (close === null) {
      noCloseFrom = afterOpen;
      continue; // unclosed comment: not a region, left to the HTML parser
    }
    const end = close.index + close[0].length;
    out.push({ kind: "mso", start, end, closed: true });
    MSO_OPEN.lastIndex = end;
  }
  let at = html.indexOf(REVEALED_CLOSER);
  while (at !== -1) {
    out.push({ kind: "mso", start: at, end: at + REVEALED_CLOSER.length, closed: true });
    at = html.indexOf(REVEALED_CLOSER, at + REVEALED_CLOSER.length);
  }
  return out;
}

export function findProtectedRegions(html: string, profile: PlatformProfile): ProtectedRegion[] {
  const system = new Set(profile.systemStrings);
  const regions: ProtectedRegion[] = findMsoRegions(html).sort((a, b) => a.start - b.start);
  const mso = regions.slice();

  // positions only move forward, so the search for the Outlook region around one never restarts
  let msoAt = 0;
  const insideMso = (i: number): ProtectedRegion | undefined => {
    while (msoAt < mso.length && (mso[msoAt] as ProtectedRegion).end <= i) msoAt++;
    const r = mso[msoAt];
    return r !== undefined && i >= r.start && i < r.end ? r : undefined;
  };
  const exhausted = new Map<string, number>();

  let i = html.indexOf("%%");
  while (i !== -1) {
    const skip = insideMso(i);
    if (skip) {
      i = html.indexOf("%%", skip.end);
      continue;
    }
    if (html.startsWith("%%[", i) || html.startsWith("%%=", i)) {
      const isBlock = html[i + 2] === "[";
      const closer = isBlock ? "]%%" : "=%%";
      const at = findCloser(html, closer, i + 3, isBlock, exhausted);
      const closed = at !== -1;
      const end = closed ? at + closer.length : unclosedEnd(html, i);
      regions.push({ kind: isBlock ? "ampBlock" : "inlineAmp", start: i, end, closed });
      i = html.indexOf("%%", Math.max(end, i + 1));
      continue;
    }
    TOKEN.lastIndex = i;
    const t = TOKEN.exec(html);
    if (t !== null) {
      const name = t[1] as string;
      const end = i + t[0].length;
      regions.push({
        kind: system.has(name.toLowerCase()) ? "system" : "token",
        start: i,
        end,
        closed: true,
        name,
      });
      i = html.indexOf("%%", end);
      continue;
    }
    i = html.indexOf("%%", i + 1);
  }

  // Sort, then let the outermost region win; merge partial overlaps into one region.
  regions.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: ProtectedRegion[] = [];
  for (const r of regions) {
    const last = merged[merged.length - 1];
    if (last && r.start < last.end) {
      if (r.end > last.end) last.end = r.end;
      continue;
    }
    merged.push({ ...r });
  }
  return merged;
}

/** Replace every region with same-length neutral placeholders so offsets stay aligned. */
export function maskRegions(html: string, regions: readonly ProtectedRegion[]): string {
  let out = "";
  let at = 0;
  for (const r of regions) {
    out += html.slice(at, r.start) + MASK_CHAR.repeat(r.end - r.start);
    at = r.end;
  }
  return out + html.slice(at);
}
