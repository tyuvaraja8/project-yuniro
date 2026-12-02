import { allChecks } from "./checks/index.js";
import { collectLinkRequests } from "./checks/linkrequests.js";
import type { CheckContext } from "./checks/types.js";
import { linkInfos } from "./checks/linkinfo.js";
import { runChecks, type RunOptions } from "./checks/run.js";
import { defaultBrand, LOCKED_RULES, type BrandConfig } from "./config/brand.js";
import { parse, type ParseIssue } from "./parser/parse.js";
import { createPatchState, currentToOriginal, type PatchState } from "./patch/engine.js";
import { sfmcProfile } from "./profiles/sfmc.js";
import type { PlatformProfile } from "./profiles/types.js";
import type {
  Finding,
  LinkCheckRequest,
  LinkResult,
  Override,
  Patch,
  Span,
  Verdict,
} from "./schema/index.js";
import { rankBlockers, type RankedBlocker } from "./verdict/rank.js";
import { applyOverrides, computeVerdict } from "./verdict/verdict.js";

/**
 * The engine's front door: pure and synchronous, no I/O. Give it the email, the brand, optional
 * link results, the current overrides and (after fixes) the patch state; get back everything the
 * API and the screens need. The same input always gives an identical report (AC-3).
 */

export interface AnalyzeInput {
  /** The ORIGINAL html as pasted. */
  html: string;
  subject?: string;
  preheader?: string;
  brand?: BrandConfig;
  profile?: PlatformProfile;
  /** Live link results (stubbed until M3), keyed by trimmed URL inside each result. */
  links?: readonly LinkResult[];
}

export interface AnalyzeOptions {
  overrides?: readonly Override[];
  /** After fixes: the patch state whose `current` text is re-checked. */
  state?: PatchState;
  /** Findings from the previous run, to report which ones are now resolved. */
  previousFindings?: readonly Finding[];
  /**
   * Finding ids that are live even though no rule produced them (AI notes still on screen), so a
   * proposed edit tied to one is not marked stale by an unrelated re-check.
   */
  keepPatchesFor?: readonly string[];
}

export interface ExemptLink {
  kind: "exempt" | "anchor";
  href: string;
  text: string;
  span: Span;
}

export interface Report {
  findings: Finding[];
  /** Previous findings that no longer apply (status "resolved"). */
  resolved: Finding[];
  /** Every patch with its lifecycle state (original coordinates). */
  patches: Patch[];
  state: PatchState;
  verdict: Verdict;
  ranked: RankedBlocker[];
  /** Optional inputs that were not provided; never a blocker. */
  notProvided: Array<"subject" | "preheader">;
  exemptLinks: ExemptLink[];
  issues: ParseIssue[];
  currentHtml: string;
}

const blank = (s: string | undefined): boolean => s === undefined || s.trim() === "";

export function analyze(input: AnalyzeInput, options: AnalyzeOptions = {}): Report {
  const brand = input.brand ?? defaultBrand;
  const profile = input.profile ?? sfmcProfile;
  const overrides = options.overrides ?? [];
  const checked = options.state ? options.state.current : input.html;
  const doc = parse(checked, profile);

  const ctx: CheckContext = {
    doc,
    profile,
    brand,
    ...(input.subject !== undefined ? { subject: input.subject } : {}),
    ...(input.preheader !== undefined ? { preheader: input.preheader } : {}),
    links: new Map((input.links ?? []).map((l) => [l.url, l])),
  };

  // Finding ids use the ORIGINAL coordinates and the ORIGINAL text, so overrides survive fixes
  // applied elsewhere, and also fixes that land inside or beside a finding's span.
  const state0 = options.state;
  let anchor: RunOptions["anchor"];
  if (state0) {
    anchor = (span: Span) => {
      const start = currentToOriginal(state0, span.start, "start");
      const end = currentToOriginal(state0, span.end, "end");
      if (start !== null && end !== null && end >= start) {
        return { span: { start, end }, text: state0.original.slice(start, end) };
      }
      return { span, text: checked.slice(span.start, span.end) };
    };
    // results belong to the URLs that were checked: remember each link's original URL
    const originalDoc = parse(state0.original, profile);
    const originalCtx = { ...ctx, doc: originalDoc };
    const byOriginalStart = new Map(
      linkInfos(originalCtx).map((i) => [i.link.href.valueStart, i.effective]),
    );
    const keys = new Map<number, string>();
    for (const l of doc.links) {
      const at = currentToOriginal(state0, l.href.valueStart, "start");
      const key = at === null ? undefined : byOriginalStart.get(at);
      if (key !== undefined) keys.set(l.href.valueStart, key);
    }
    ctx.originalLinkKeys = keys;
  }
  const run = runChecks(ctx, allChecks, anchor ? { anchor } : {});

  // Patches: first run creates the state; later runs keep every existing patch (so dismissed
  // stays dismissed) and add fresh proposals that map back to the original text.
  let state: PatchState;
  if (!state0) {
    state = createPatchState(input.html, doc.regions, run.patches);
  } else {
    const byId = new Map(state0.patches.map((p) => [p.id, p]));
    const added: Patch[] = [];
    for (const p of run.patches) {
      const start = currentToOriginal(state0, p.start);
      const end = currentToOriginal(state0, p.end);
      if (start === null || end === null) continue;
      if (state0.original.slice(start, end) !== p.expected) continue;
      const mapped: Patch = { ...p, start, end };
      const existing = byId.get(p.id);
      if (!existing) added.push(mapped);
      else if (existing.state === "stale") byId.set(p.id, mapped);
    }
    state = {
      ...state0,
      patches: [...state0.patches.map((p) => byId.get(p.id) ?? p), ...added],
    };
  }

  // A proposed patch whose finding no longer exists (its text changed after another fix, so the
  // finding got a new id and a fresh proposal) is superseded: mark it stale instead of letting
  // it conflict with its replacement.
  const liveFindingIds = new Set([
    ...run.findings.map((f) => f.id),
    ...(options.keepPatchesFor ?? []),
  ]);
  if (state0) {
    state = {
      ...state,
      patches: state.patches.map((p): Patch =>
        p.state === "proposed" && !liveFindingIds.has(p.findingId)
          ? {
              ...p,
              state: "stale",
              note: "Stale: the issue changed after another fix was applied.",
            }
          : p,
      ),
    };
  }

  const known = new Set(state.patches.map((p) => p.id));
  const withPatches = run.findings.map((f) => ({
    ...f,
    patchIds: f.patchIds.filter((id) => known.has(id)),
  }));
  const findings = applyOverrides(withPatches, overrides);
  const notProvided: Array<"subject" | "preheader"> = [];
  if (blank(input.subject)) notProvided.push("subject");
  if (blank(input.preheader)) notProvided.push("preheader");
  const computed = computeVerdict(findings, overrides, {
    notProvided,
    disabledRules: brand.rules.disabled.filter((id) => !LOCKED_RULES.includes(id)),
  });

  const ranked = rankBlockers(findings, doc);
  // open blockers are listed in ranked order, so a viewer never has to rank anything itself
  const open = new Set(computed.openBlockers);
  const order = ranked.map((r) => r.finding.id).filter((id) => open.has(id));
  const placed = new Set(order);
  const verdict: Verdict = {
    ...computed,
    openBlockers: [...order, ...computed.openBlockers.filter((id) => !placed.has(id))],
  };

  const now = new Set(findings.map((f) => f.id));
  const resolved = (options.previousFindings ?? [])
    .filter((f) => f.ruleId !== "CHECK-FAILED" && !now.has(f.id))
    .map((f): Finding => ({ ...f, status: "resolved" }));

  const exemptLinks: ExemptLink[] = linkInfos(ctx)
    .filter((i) => i.kind === "exempt" || i.kind === "anchor")
    .map((i) => ({
      kind: i.kind as "exempt" | "anchor",
      href: i.trimmed,
      text: i.link.text,
      span: { start: i.link.start, end: i.link.end },
    }));

  return {
    findings,
    resolved,
    patches: state.patches as Patch[],
    state,
    verdict,
    ranked,
    notProvided,
    exemptLinks,
    issues: doc.issues,
    currentHtml: checked,
  };
}

/**
 * The URLs the link checker should be asked about for this email (pure; makes no request). Feed
 * the checker's results back into `analyze()` as `links`.
 */
export function linkRequestsFor(input: AnalyzeInput): LinkCheckRequest[] {
  const profile = input.profile ?? sfmcProfile;
  const ctx: CheckContext = {
    doc: parse(input.html, profile),
    profile,
    brand: input.brand ?? defaultBrand,
    links: new Map(),
  };
  return collectLinkRequests(ctx);
}
