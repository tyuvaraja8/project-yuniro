import type { ProtectedRegion } from "../parser/protected.js";
import type { Patch } from "../schema/index.js";

/**
 * Patch engine (SPEC sections 7 and 12). Every patch is an exact `(start, end, replacement)` edit
 * against the ORIGINAL string; offsets never change meaning. The current text is always rebuilt
 * from the original plus the applied edits, so there is no re-serialization and no drift.
 * There is no undo: a patch is proposed, then applied, dismissed or stale (accepted is final).
 */

export interface PatchState {
  readonly original: string;
  /** Original with every applied patch spliced in. */
  readonly current: string;
  readonly regions: readonly ProtectedRegion[];
  /** Every patch with its lifecycle state. */
  readonly patches: readonly Patch[];
  /** Applied patches in the order they were applied. */
  readonly applied: readonly Patch[];
}

export type RejectionReason =
  | "unknown-patch"
  | "not-proposed"
  | "out-of-range"
  | "mismatch"
  | "protected-region"
  | "protected-syntax"
  | "overlap";

export interface Rejection {
  patchId: string;
  reason: RejectionReason;
  conflictsWith?: string[];
}

export interface ApplyResult {
  state: PatchState;
  /** Patches applied by this call, in the order applied (descending start offset). */
  applied: Patch[];
  rejected: Rejection[];
}

type MakePatchInput = Omit<Patch, "expected" | "state" | "note">;

/** Build a proposed patch, capturing the original text at its span as `expected`. */
export function makePatch(original: string, input: MakePatchInput): Patch {
  return { ...input, expected: original.slice(input.start, input.end), state: "proposed" };
}

export function createPatchState(
  original: string,
  regions: readonly ProtectedRegion[],
  patches: readonly Patch[],
): PatchState {
  return { original, current: original, regions, patches: [...patches], applied: [] };
}

/** Do two edit ranges collide? Touching ranges do not; two insertions at one point do. */
function overlaps(a: { start: number; end: number }, b: { start: number; end: number }): boolean {
  if (a.start === a.end && b.start === b.end) return a.start === b.start;
  return a.start < b.end && b.start < a.end;
}

/**
 * A patch may touch a protected region only by targeting that exact region, and only a rule fix
 * may do that: an LLM patch never touches protected text (CLAUDE.md rules 2 and 7).
 */
export function violatesProtection(p: Patch, regions: readonly ProtectedRegion[]): boolean {
  const touches = (r: ProtectedRegion): boolean => {
    if (p.origin === "rule" && p.start === r.start && p.end === r.end) return false;
    if (p.start === p.end) return r.start < p.start && p.start < r.end;
    return p.start < r.end && r.start < p.end;
  };
  if (!isOrdered(regions)) return regions.some(touches);

  // The parser lists regions in order and never overlapping, so their ends are in order too:
  // find the first region that ends after the patch starts, then look only at regions that begin
  // before the patch ends. (A 2 MB email can hold ~90,000 regions and as many proposed fixes.)
  let lo = 0;
  let hi = regions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((regions[mid] as ProtectedRegion).end > p.start) hi = mid;
    else lo = mid + 1;
  }
  const limit = p.start === p.end ? p.start : p.end;
  for (let i = lo; i < regions.length; i++) {
    const r = regions[i] as ProtectedRegion;
    if (r.start >= limit) break;
    if (touches(r)) return true;
  }
  return false;
}

const orderedCache = new WeakMap<readonly ProtectedRegion[], boolean>();

/** True when the regions are sorted by start with non-decreasing ends (checked once per list). */
function isOrdered(regions: readonly ProtectedRegion[]): boolean {
  const known = orderedCache.get(regions);
  if (known !== undefined) return known;
  let ordered = true;
  for (let i = 1; i < regions.length && ordered; i++) {
    const [a, b] = [regions[i - 1] as ProtectedRegion, regions[i] as ProtectedRegion];
    ordered = b.start >= a.start && b.end >= a.end;
  }
  orderedCache.set(regions, ordered);
  return ordered;
}

const PROTECTED_SYNTAX = /%%|<!--\s*\[if|<!\[endif\]/i;

function targetsRegion(p: Patch, regions: readonly ProtectedRegion[]): boolean {
  return regions.some((r) => p.start === r.start && p.end === r.end);
}

/** True when `i` falls between the two halves of a surrogate pair. */
function splitsSurrogate(s: string, i: number): boolean {
  if (i <= 0 || i >= s.length) return false;
  const before = s.charCodeAt(i - 1);
  const after = s.charCodeAt(i);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff;
}

function render(original: string, edits: readonly Patch[]): string {
  const ordered = [...edits].sort((a, b) => a.start - b.start || a.end - b.end);
  let out = "";
  let at = 0;
  for (const e of ordered) {
    out += original.slice(at, e.start) + e.replacement;
    at = e.end;
  }
  return out + original.slice(at);
}

/**
 * Apply the selected proposed patches. Each is validated (range, expected text, protected
 * regions, overlap with already-applied or earlier-selected patches); valid ones are spliced in
 * together, then every other proposed patch is re-validated and marked stale if it now overlaps.
 */
export function applyPatches(state: PatchState, ids: readonly string[]): ApplyResult {
  const byId = new Map(state.patches.map((p) => [p.id, p]));
  const accepted: Patch[] = [];
  const rejected: Rejection[] = [];

  for (const id of new Set(ids)) {
    const p = byId.get(id);
    if (!p) {
      rejected.push({ patchId: id, reason: "unknown-patch" });
      continue;
    }
    if (p.state !== "proposed") {
      rejected.push({ patchId: id, reason: "not-proposed" });
      continue;
    }
    if (
      !Number.isInteger(p.start) ||
      !Number.isInteger(p.end) ||
      p.start < 0 ||
      p.end < p.start ||
      p.end > state.original.length ||
      splitsSurrogate(state.original, p.start) ||
      splitsSurrogate(state.original, p.end)
    ) {
      rejected.push({ patchId: id, reason: "out-of-range" });
      continue;
    }
    if (state.original.slice(p.start, p.end) !== p.expected) {
      rejected.push({ patchId: id, reason: "mismatch" });
      continue;
    }
    if (violatesProtection(p, state.regions)) {
      rejected.push({ patchId: id, reason: "protected-region" });
      continue;
    }
    // Replacement text may not create or alter protected syntax, except in a fix that targets a
    // whole region (a dedicated, tested fix such as adding a token fallback).
    const replacement = p.allowsSystemString
      ? p.replacement.split(`%%${p.allowsSystemString}%%`).join("")
      : p.replacement;
    if (PROTECTED_SYNTAX.test(replacement) && !targetsRegion(p, state.regions)) {
      rejected.push({ patchId: id, reason: "protected-syntax" });
      continue;
    }
    const conflicts = [...state.applied, ...accepted].filter((q) => overlaps(p, q));
    if (conflicts.length > 0) {
      rejected.push({ patchId: id, reason: "overlap", conflictsWith: conflicts.map((q) => q.id) });
      continue;
    }
    accepted.push(p);
  }

  const inApplyOrder = [...accepted].sort((a, b) => b.start - a.start || b.end - a.end);
  const acceptedIds = new Set(inApplyOrder.map((p) => p.id));
  const allApplied = [
    ...state.applied,
    ...inApplyOrder.map((p) => ({ ...p, state: "applied" as const })),
  ];
  const current = render(state.original, allApplied);

  const patches = state.patches.map((p): Patch => {
    if (acceptedIds.has(p.id)) return { ...p, state: "applied" };
    if (p.state !== "proposed") return p;
    const hit = allApplied.find((q) => overlaps(p, q));
    if (hit) return { ...p, state: "stale", note: `Stale: overlaps applied patch ${hit.id}.` };
    return p;
  });

  return {
    state: {
      original: state.original,
      current,
      regions: state.regions,
      patches,
      applied: allApplied,
    },
    applied: allApplied.slice(state.applied.length),
    rejected,
  };
}

/** A dismissed patch changes no HTML; the finding it belongs to stays open. */
export function dismissPatch(state: PatchState, id: string): PatchState {
  const patches = state.patches.map((p): Patch =>
    p.id === id && p.state === "proposed" ? { ...p, state: "dismissed" } : p,
  );
  return { ...state, patches };
}

/**
 * Map an offset in the original to the current text. Returns null when the offset falls strictly
 * inside a span an applied patch replaced. An insertion exactly at `offset` lands before a span
 * START (`edge: "start"`, the default) and after a span END (`edge: "end"`), so a mapped span
 * never swallows text inserted next to it.
 */
export function originalToCurrent(
  state: PatchState,
  offset: number,
  edge: "start" | "end" = "start",
): number | null {
  let delta = 0;
  for (const e of state.applied) {
    if (e.start < offset && offset < e.end) return null;
    if (edge === "end" && e.start === e.end && e.start === offset) continue;
    if (e.end <= offset) delta += e.replacement.length - (e.end - e.start);
  }
  return offset + delta;
}

/**
 * Map an offset in the current text back to the original. Returns null when the offset falls
 * strictly inside text an applied patch inserted. At a pure deletion the current offset stands for
 * both sides of the deleted text: `edge: "start"` (a span start, the default) maps past it and
 * `edge: "end"` (a span end) maps to before it.
 */
export function currentToOriginal(
  state: PatchState,
  offset: number,
  edge: "start" | "end" = "start",
): number | null {
  const ordered = [...state.applied].sort((a, b) => a.start - b.start || a.end - b.end);
  let shift = 0;
  for (const e of ordered) {
    const curStart = e.start + shift;
    const curEnd = curStart + e.replacement.length;
    if (offset <= curStart) {
      if (offset === curStart && e.replacement === "" && e.end > e.start && edge === "start")
        return e.end;
      return offset - shift;
    }
    if (offset < curEnd) return null;
    shift += e.replacement.length - (e.end - e.start);
  }
  return offset - shift;
}

/**
 * A span in the current text, as the smallest span of the ORIGINAL text that covers it. A span that
 * touches text an applied fix wrote has no exact original position, so its ends are widened to the
 * edges of the range that fix replaced. The result is always a valid range of the original (never a
 * current-text offset passed off as an original one).
 */
export function enclosingOriginalSpan(
  state: PatchState,
  span: { start: number; end: number },
): { start: number; end: number } {
  const ordered = [...state.applied].sort((a, b) => a.start - b.start || a.end - b.end);
  /** The original range of the applied fix whose written text strictly contains this offset. */
  const writtenAround = (offset: number): { start: number; end: number } | undefined => {
    let shift = 0;
    for (const e of ordered) {
      const curStart = e.start + shift;
      const curEnd = curStart + e.replacement.length;
      if (curStart < offset && offset < curEnd) return { start: e.start, end: e.end };
      shift += e.replacement.length - (e.end - e.start);
    }
    return undefined;
  };
  const start = currentToOriginal(state, span.start, "start") ?? writtenAround(span.start)?.start;
  const end = currentToOriginal(state, span.end, "end") ?? writtenAround(span.end)?.end;
  const safeStart = Math.min(Math.max(start ?? 0, 0), state.original.length);
  const safeEnd = Math.min(
    Math.max(end ?? state.original.length, safeStart),
    state.original.length,
  );
  return { start: safeStart, end: safeEnd };
}

/**
 * Where an insertion point of the current text sits in the original. Like `currentToOriginal`, plus one
 * case it can not answer: a point just before text an applied edit kept unchanged as its tail (an
 * insertion written as "replace the closing tag with a paragraph and the same closing tag"). A new
 * insertion there belongs at the START of that edit, which touches it without overlapping it.
 */
export function insertionPointToOriginal(state: PatchState, offset: number): number | null {
  const direct = currentToOriginal(state, offset, "start");
  if (direct !== null) return direct;
  const ordered = [...state.applied].sort((a, b) => a.start - b.start || a.end - b.end);
  let shift = 0;
  for (const e of ordered) {
    const curStart = e.start + shift;
    const curEnd = curStart + e.replacement.length;
    if (curStart < offset && offset < curEnd) {
      const keptTail =
        e.expected !== "" &&
        e.replacement.endsWith(e.expected) &&
        offset === curEnd - e.expected.length;
      return keptTail ? e.start : null;
    }
    shift += e.replacement.length - (e.end - e.start);
  }
  return null;
}
