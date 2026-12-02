import { LOCKED_RULES } from "../config/brand.js";
import { violatesProtection } from "../patch/engine.js";
import type { Finding, Patch, Span } from "../schema/index.js";
import { RULE_CATALOG } from "./catalog.js";
import { stableId } from "./helpers.js";
import type { Check, CheckContext, Proposal } from "./types.js";

const SEVERITY_RANK = { info: 0, warning: 1, blocker: 2 } as const;

export interface RunOptions {
  /**
   * Map a span in the text being checked back to ORIGINAL coordinates and return the original
   * text there, so finding ids (and therefore overrides) survive fixes applied inside or beside
   * the span. Defaults to the identity on the checked text.
   */
  anchor?: (span: Span) => { span: Span; text: string };
}

export interface RunResult {
  findings: Finding[];
  patches: Patch[];
}

/**
 * Run the checks and turn proposals into findings and safe patches. One failing check never takes
 * down the run: it becomes an info finding and the rest continue (engine rule).
 */
export function runChecks(
  ctx: CheckContext,
  checks: readonly Check[],
  options: RunOptions = {},
): RunResult {
  const html = ctx.doc.html;
  const proposals: Proposal[] = [];
  const failed: Finding[] = [];

  for (const check of checks) {
    try {
      proposals.push(...check.run(ctx));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failed.push({
        id: stableId("CHECK-FAILED", check.name),
        ruleId: "CHECK-FAILED",
        category: "content",
        severity: "info",
        source: "rule",
        span: { start: 0, end: 0 },
        message: "One check could not run, so its results are missing from this report.",
        evidence: { check: check.name, error: message },
        patchIds: [],
        status: "open",
      });
    }
  }

  const firstUnclosed = ctx.doc.regions.find((r) => !r.closed);
  const seen = new Map<string, number>();
  const byEdit = new Map<string, Patch>();
  const findings: Finding[] = [];
  const patches: Patch[] = [];

  const ordered = proposals
    .map((p, i) => ({ p, i }))
    .sort(
      (a, b) =>
        a.p.span.start - b.p.span.start ||
        a.p.span.end - b.p.span.end ||
        a.p.ruleId.localeCompare(b.p.ruleId) ||
        a.i - b.i,
    );

  // brand rule controls: a disabled rule is silent; a lowered rule keeps its finding at the lower
  // severity (it never goes up, and a proposal already below the target keeps its own severity)
  // (the schema refuses these too; ignoring them here keeps the lock for any caller)
  const disabled = new Set(ctx.brand.rules.disabled.filter((id) => !LOCKED_RULES.includes(id)));

  for (const { p } of ordered) {
    if (disabled.has(p.ruleId)) continue;
    const target = LOCKED_RULES.includes(p.ruleId)
      ? undefined
      : ctx.brand.rules.downgrade[p.ruleId];
    const severity =
      target !== undefined && SEVERITY_RANK[target] < SEVERITY_RANK[p.severity]
        ? target
        : p.severity;
    const info = RULE_CATALOG[p.ruleId];
    const anchored = options.anchor?.(p.span);
    const original = anchored?.span ?? p.span;
    const text =
      typeof p.evidence?.text === "string"
        ? p.evidence.text
        : (anchored?.text ?? html.slice(p.span.start, p.span.end));
    const base = stableId(p.ruleId, original.start, original.end, text);
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    const id = n === 0 ? base : `${base}-${n + 1}`;

    const patchIds: string[] = [];
    (p.fixes ?? []).forEach((fix, k) => {
      const patch: Patch = {
        id: `${id}:${k + 1}`,
        findingId: id,
        start: fix.start,
        end: fix.end,
        expected: html.slice(fix.start, fix.end),
        replacement: fix.replacement,
        reason: fix.reason,
        risk: fix.risk,
        origin: "rule",
        state: "proposed",
      };
      if (violatesProtection(patch, ctx.doc.regions)) return;
      // past the first unclosed region the parse can not be trusted, so nothing there is offered;
      // the one exception is the edit that closes that region itself
      const closesIt =
        p.ruleId === "TOK-002" &&
        firstUnclosed !== undefined &&
        firstUnclosed.kind === "inlineAmp" &&
        patch.start === firstUnclosed.start &&
        patch.end === firstUnclosed.end;
      if (firstUnclosed && patch.start >= firstUnclosed.start && !closesIt) return;
      // two findings proposing the identical edit share one patch, so applying everything
      // never conflicts with itself
      const key = `${patch.start}:${patch.end}:${patch.replacement}`;
      const shared = byEdit.get(key);
      if (shared) {
        patchIds.push(shared.id);
        return;
      }
      byEdit.set(key, patch);
      patches.push(patch);
      patchIds.push(patch.id);
    });

    findings.push({
      id,
      ruleId: p.ruleId,
      category: info?.category ?? "content",
      severity,
      source: "rule",
      span: p.span,
      message: p.message,
      ...(p.evidence ? { evidence: p.evidence } : {}),
      patchIds,
      status: "open",
    });
  }

  return { findings: [...findings, ...failed], patches };
}
