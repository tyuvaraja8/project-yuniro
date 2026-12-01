import { RULE_CATALOG } from "../checks/catalog.js";
import type { Category, Finding, Override, Verdict } from "../schema/index.js";

/**
 * The verdict comes ONLY from deterministic (source: "rule") findings and human overrides
 * (SPEC section 11, ADR-003). LLM findings are ignored here, so they can never create, clear or
 * change a blocker. There is no numeric score.
 */

const isOverridden = (f: Finding, overridden: ReadonlySet<string>): boolean =>
  f.status === "overridden" || overridden.has(f.id);

/** Mark findings that have a matching override as overridden (returns new objects). */
export function applyOverrides(
  findings: readonly Finding[],
  overrides: readonly Override[],
): Finding[] {
  const ids = new Set(overrides.map((o) => o.findingId));
  return findings.map((f) => (ids.has(f.id) ? { ...f, status: "overridden" as const } : f));
}

export interface VerdictOptions {
  /** Optional inputs that were not provided: their categories are left out of the counts. */
  notProvided?: ReadonlyArray<"subject" | "preheader">;
  /** Rules a brand switched off: they are left out of the counts, not shown as passes. */
  disabledRules?: readonly string[];
}

export function computeVerdict(
  findings: readonly Finding[],
  overrides: readonly Override[],
  options: VerdictOptions = {},
): Verdict {
  const skipped = new Set<string>(options.notProvided ?? []);
  const disabled = new Set<string>(options.disabledRules ?? []);
  const overridden = new Set(overrides.map((o) => o.findingId));
  const deterministic = findings.filter((f) => f.source === "rule");

  const openBlockers = deterministic
    .filter((f) => f.severity === "blocker" && !isOverridden(f, overridden))
    .map((f) => f.id);

  // pass / warn / fail per rule id, grouped by category
  const byCategory: Partial<Record<Category, { pass: number; warn: number; fail: number }>> = {};
  for (const [ruleId, info] of Object.entries(RULE_CATALOG)) {
    if (skipped.has(info.category) || disabled.has(ruleId)) continue;
    const open = deterministic.filter((f) => f.ruleId === ruleId && !isOverridden(f, overridden));
    const counts = (byCategory[info.category] ??= { pass: 0, warn: 0, fail: 0 });
    if (open.some((f) => f.severity === "blocker")) counts.fail += 1;
    else if (open.some((f) => f.severity === "warning")) counts.warn += 1;
    else counts.pass += 1;
  }

  return { result: openBlockers.length > 0 ? "no-go" : "go", openBlockers, byCategory };
}
