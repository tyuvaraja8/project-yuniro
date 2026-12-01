import type { Override } from "../schema/index.js";

/**
 * Human overrides ("Mark as OK"). Pure list operations: the caller supplies the timestamp, so the
 * engine never reads a clock. An override is keyed to a finding's stable id, so it survives
 * re-runs and fixes elsewhere, and silently stops matching if the finding's span changes.
 */

export function addOverride(
  overrides: readonly Override[],
  findingId: string,
  note: string,
  at: string,
): Override[] {
  const trimmed = note.trim();
  if (trimmed === "") throw new Error("An override needs a note explaining why it is OK.");
  return [...overrides.filter((o) => o.findingId !== findingId), { findingId, note: trimmed, at }];
}

export function clearOverride(overrides: readonly Override[], findingId: string): Override[] {
  return overrides.filter((o) => o.findingId !== findingId);
}
