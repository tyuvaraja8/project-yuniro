import { randomBytes } from "node:crypto";
import {
  AnalysisSchema,
  addOverride,
  analyze,
  applyPatches,
  buildAutoFixes,
  effectiveSampleRecord,
  type RecordEntry,
  buildGuidedPatch,
  guidedKindOf,
  guidedOffers,
  parse,
  sfmcProfile,
  validateLine,
  suggestField,
  violatesProtection,
  runAdvisory,
  runExplainer,
  runRundown,
  type AdvisoryProvider,
  type AdvisoryResult,
  type ExplainerResult,
  type RundownItem,
  type RundownResult,
  type RundownVerdict,
  buildSummary,
  clearOverride,
  dismissPatch,
  linkRequestsFor,
  type Analysis,
  type ApiError,
  type BrandConfig,
  type BrandInfo,
  type CreateAnalysisRequest,
  type Finding,
  type InputChange,
  type LinkResult,
  type Patch,
  type PlatformProfile,
  type ProfileInfo,
  type PatchStatus,
  type Report,
  type StageName,
  type StageState,
  type StreamEvent,
  type Verdict,
} from "@yuniro/engine";
import type { LinkChecker } from "@yuniro/engine/network";
import { renderReport } from "./report.js";
import { ID_PATTERN, type LoggedEvent, type Session, type Storage } from "./storage/types.js";

export const VERSION = "0.1.0";

/** An error the HTTP layer turns into the API's error contract (SPEC section 6). */
export class ServiceError extends Error {
  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413,
    readonly body: ApiError,
  ) {
    super(body.error);
    this.name = "ServiceError";
  }
}

const notFound = (): ServiceError => new ServiceError(404, { error: "not_found" });

export interface ServiceDeps {
  storage: Storage;
  checker: LinkChecker;
  /** One brand ruleset (the older way), or several by id with a default. */
  brand?: BrandConfig;
  brands?: Record<string, BrandConfig>;
  defaultBrand?: string;
  /** Extra platform profiles by id (the built-in `sfmc` profile is always there). */
  profiles?: Record<string, PlatformProfile>;
  /** Where analyses run. Default: right away, in this process. */
  queue?: JobQueue;
  /** Told once when an analysis finishes: ids and counts only. May be slow or fail; neither matters. */
  onComplete?: (summary: CompletionSummary) => void | Promise<void>;
  /** The advisory seam. None in Phase 1: the stage then reads "skipped". */
  advisory?: AdvisoryProvider;
  advisoryTimeoutMs?: number;
  /** Which AI tasks to run (default: the review and the AMPscript explainer). */
  advisoryTasks?: ReadonlyArray<"rundown" | "review" | "explain">;
  /** The shipped synthetic samples, offered to the screens in demo mode (empty otherwise). */
  demoSamples?: DemoSample[];
  now?: () => number;
  newId?: () => string;
  /** Structured log lines: ids, stages and durations only, never email content. */
  log?: (entry: Record<string, unknown>) => void;
}

/**
 * Where the analysis pipeline runs. The default runs it at once in this process; a real work queue
 * (another process, another machine) only has to implement this and call the job when it is ready.
 */
export interface JobQueue {
  enqueue(job: () => Promise<void>): Promise<void>;
}

export const inlineQueue: JobQueue = { enqueue: (job) => job() };

/** What a finished analysis tells the outside world. Never the email, subject or any finding text. */
export interface CompletionSummary {
  id: string;
  finishedAt: string;
  brand: string;
  profile: string;
  verdict: "go" | "no-go";
  blockers: number;
  warnings: number;
  findings: number;
  elapsedMs: number;
}

export interface PatchView extends Patch {
  preview: { before: string; after: string };
}

export interface ApplyOutcome {
  applied: Patch[];
  rejected: Array<{ patchId: string; reason: string }>;
  currentHtml: string;
  patches: Patch[];
  findings: Finding[];
  verdict: Verdict;
}

export interface Health {
  version: string;
  linkCheckMode: LinkChecker["mode"];
  storageMode: Storage["mode"];
  /** True when the hosted-model demo is on. */
  aiDemo: boolean;
}

export interface AnalysisService {
  create(request: CreateAnalysisRequest): Promise<{ id: string; done: Promise<void> }>;
  get(id: string): Promise<Analysis>;
  events(id: string, afterSeq: number): Promise<LoggedEvent[]>;
  isRunning(id: string): boolean;
  /** Called whenever an event is appended for this analysis; returns an unsubscribe function. */
  subscribe(id: string, listener: () => void): () => void;
  setOverride(
    id: string,
    findingId: string,
    note: string,
  ): Promise<{ verdict: Verdict; finding: Finding }>;
  clearOverride(id: string, findingId: string): Promise<{ verdict: Verdict; finding: Finding }>;
  listPatches(id: string, state?: PatchStatus): Promise<PatchView[]>;
  applyPatches(id: string, patchIds: string[]): Promise<ApplyOutcome>;
  dismissPatch(id: string, patchId: string): Promise<Patch>;
  /** Turn a value the person typed into a proposed patch (not applied) for a finding that needs one. */
  proposeGuidedFix(id: string, findingId: string, value: string): Promise<PatchView>;
  /** Replace the subject line with a typed one; recorded, and the checks run again. */
  changeSubject(id: string, value: string): Promise<{ change: InputChange; verdict: Verdict }>;
  changePreheader(id: string, value: string): Promise<{ change: InputChange; verdict: Verdict }>;
  /** Propose a suggested value for every finding that has one (nothing is applied). */
  autoFixes(id: string): Promise<AutoFixOutcome>;
  exportHtml(id: string): Promise<string>;
  health(): Health;
  listBrands(): BrandInfo[];
  listProfiles(): ProfileInfo[];
  /** Synthetic demo samples to load into the Analyze page; empty unless demo mode is on. */
  listDemoSamples(): DemoSample[];
}

export interface AutoFixOutcome {
  proposed: PatchView[];
  skipped: Array<{ findingId: string; ruleId: string; reason: string }>;
  /** The sample record whose values filled in fallbacks (the brand's own over the built-in ones). */
  record: RecordEntry[];
}

export interface DemoSample {
  id: string;
  title: string;
  html: string;
  subject?: string;
  preheader?: string;
}

const STAGES: StageName[] = ["parse", "static", "links", "llm", "verdict"];
const PROVISIONAL: Verdict = { result: "no-go", openBlockers: [], byCategory: {} };
const STILL_CHECKING = {
  headline: "Still checking: these results are not final yet.",
  points: [] as string[],
};

/**
 * The findings as a short list for the AI rundown: open rule findings, blockers first (in the server's
 * ranked order), then warnings, at most a dozen, each with the few words it points at. The email
 * itself is never part of it.
 */
function rundownDigest(
  s: Session,
  shown: string,
): { items: RundownItem[]; verdict: RundownVerdict } {
  const open = s.findings.filter((f) => f.status === "open" && f.source === "rule");
  const rank = new Map((s.verdict?.openBlockers ?? []).map((id, i) => [id, i]));
  const ordered = [
    ...open
      .filter((f) => rank.has(f.id))
      .sort((a, b) => (rank.get(a.id) as number) - (rank.get(b.id) as number)),
    ...open.filter((f) => !rank.has(f.id) && f.severity === "warning"),
  ];
  const items = ordered.slice(0, 12).map((f) => ({
    rule: f.ruleId,
    severity: f.severity,
    message: f.message,
    text:
      f.span.end > f.span.start
        ? shown.slice(f.span.start, Math.min(f.span.end, f.span.start + 80))
        : "",
  }));
  return {
    items,
    verdict: {
      result: s.verdict?.result ?? "no-go",
      blockers: s.verdict?.openBlockers.length ?? 0,
      warnings: open.filter((f) => f.severity === "warning").length,
    },
  };
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

export function createAnalysisService(deps: ServiceDeps): AnalysisService {
  const { storage, checker } = deps;
  // a Map, so an id such as "constructor" or "__proto__" is just an unknown name, never a built-in
  const brands = new Map<string, BrandConfig>(
    Object.entries(deps.brands ?? (deps.brand ? { [deps.brand.brand]: deps.brand } : {})),
  );
  const defaultBrandId = deps.defaultBrand ?? [...brands.keys()][0];
  if (defaultBrandId === undefined || !brands.has(defaultBrandId)) {
    throw new Error("The analysis service needs at least one brand, and the default must exist.");
  }
  /** The ruleset an analysis was started with (sessions from before brands carry none). */
  const brandOf = (s: Session): BrandConfig => {
    const found = brands.get(s.input.brand ?? defaultBrandId);
    // never judge an analysis under a different ruleset than the one it was started with
    if (!found) throw new Error("This analysis used a brand ruleset that is no longer available.");
    return found;
  };
  // the built-in SFMC profile is always there and can not be replaced; others come from config/profiles
  const profiles = new Map<string, PlatformProfile>([
    ...Object.entries(deps.profiles ?? {}).filter(([id]) => id !== "sfmc"),
    ["sfmc", sfmcProfile],
  ]);
  const defaultProfileId = "sfmc";
  /** The platform profile an analysis was started with. */
  const profileOf = (s: Session): PlatformProfile => {
    const found = profiles.get(s.input.profile);
    if (!found)
      throw new Error("This analysis used a platform profile that is no longer available.");
    return found;
  };
  const queue = deps.queue ?? inlineQueue;
  const now = deps.now ?? Date.now;
  const newId = deps.newId ?? ((): string => randomBytes(16).toString("hex"));
  const log = deps.log ?? ((): void => undefined);

  // Per-instance bookkeeping for live connections and write ordering. This is not analysis state:
  // everything about an analysis lives in the storage.
  const running = new Set<string>();
  const listeners = new Map<string, Set<() => void>>();
  const locks = new Map<string, Promise<unknown>>();

  const withLock = <T>(id: string, task: () => Promise<T>): Promise<T> => {
    const run = (locks.get(id) ?? Promise.resolve()).then(task, task);
    locks.set(
      id,
      run.catch(() => undefined),
    );
    return run;
  };

  const load = async (id: string): Promise<Session> => {
    if (!ID_PATTERN.test(id)) throw notFound();
    const s = await storage.get(id);
    if (!s) throw notFound();
    return s;
  };

  const emit = async (id: string, event: StreamEvent): Promise<void> => {
    await storage.append(id, event);
    for (const l of listeners.get(id) ?? []) l();
  };

  const toAnalysis = (s: Session): Analysis =>
    AnalysisSchema.parse({
      id: s.id,
      createdAt: s.createdAt,
      input: s.input,
      stages: s.stages,
      findings: s.findings,
      links: s.links,
      patches: s.state?.patches ?? [],
      overrides: s.overrides,
      verdict: s.verdict ?? PROVISIONAL,
      ranking: s.ranking,
      summary:
        !s.complete && s.stages.verdict.state !== "done"
          ? STILL_CHECKING
          : buildSummary({
              verdict: s.verdict ?? PROVISIONAL,
              findings: s.findings,
              ranking: s.ranking,
              links: s.links,
              overrides: s.overrides,
              notProvided: (["subject", "preheader"] as const).filter(
                (k) => (s.input[k] ?? "").trim() === "",
              ),
            }),
      ...(s.rundown ? { rundown: { text: s.rundown.text, source: "llm" as const } } : {}),
      explanations: s.explanations ?? [],
      guided: guidedOffers(s.findings).map((o) => {
        const live = (s.state?.patches ?? []).find(
          (p) => p.state === "proposed" && p.findingId === o.findingId && p.id.startsWith("g-"),
        );
        const finding =
          o.kind === "subject" || o.kind === "preheader"
            ? s.findings.find((f) => f.id === o.findingId)
            : undefined;
        const suggested = finding ? fieldSuggestion(s, finding) : undefined;
        return {
          ...o,
          ...(live ? { proposed: live.id } : {}),
          ...(suggested !== undefined ? { suggested } : {}),
        };
      }),
      inputChanges: s.inputChanges ?? [],
      appliedOrder: (s.state?.applied ?? []).map((p) => p.id),
      currentHtml: s.state?.current ?? s.input.html,
    });

  /** A suggested subject or preheader (worked out from the text, never the HTML), if the brand still exists. */
  const fieldSuggestion = (s: Session, finding: Finding): string | undefined => {
    try {
      return suggestField(
        finding,
        {
          ...(s.input.subject !== undefined ? { subject: s.input.subject } : {}),
          ...(s.input.preheader !== undefined ? { preheader: s.input.preheader } : {}),
        },
        brandOf(s),
      );
    } catch {
      return undefined;
    }
  };

  /** Re-check the email in its current form and fold the report into the session. */
  const rerun = (s: Session): Report => {
    const report = analyze(
      {
        html: s.input.html,
        ...(s.input.subject !== undefined ? { subject: s.input.subject } : {}),
        ...(s.input.preheader !== undefined ? { preheader: s.input.preheader } : {}),
        brand: brandOf(s),
        profile: profileOf(s),
        links: s.links,
      },
      {
        overrides: s.overrides,
        ...(s.state ? { state: s.state } : {}),
        previousFindings: s.findings.filter((f) => f.source === "rule"),
        // a person's edit of AI-flagged text stays valid while that AI note is still shown
        keepPatchesFor: (s.advisory ?? []).map((f) => f.id),
      },
    );
    s.state = report.state;
    s.findings = [...report.findings, ...report.resolved, ...(s.advisory ?? [])];
    s.verdict = report.verdict;
    s.ranking = report.ranked.map((r) => ({
      findingId: r.finding.id,
      rank: r.rank,
      reason: r.reason,
    }));
    return report;
  };

  const setStage = async (id: string, name: StageName, patch: StageState): Promise<void> => {
    await withLock(id, async () => {
      const s = await load(id);
      s.stages[name] = patch;
      await storage.save(s);
    });
    await emit(id, { type: "stage", data: { name, ...patch } });
  };

  /** Hand the hook the counts of a finished analysis; whatever it does, the analysis is not affected. */
  async function tellHook(id: string, elapsedMs: number): Promise<void> {
    try {
      const s = await load(id);
      const open = s.findings.filter((f) => f.status === "open" && f.source === "rule");
      const summary: CompletionSummary = {
        id,
        finishedAt: new Date(now()).toISOString(),
        brand: s.input.brand ?? defaultBrandId ?? "",
        profile: s.input.profile,
        verdict: s.verdict?.result ?? "no-go",
        blockers: s.verdict?.openBlockers.length ?? 0,
        warnings: open.filter((f) => f.severity === "warning").length,
        findings: open.length,
        elapsedMs,
      };
      const result = deps.onComplete?.(summary);
      if (result && typeof (result as Promise<void>).catch === "function") {
        void (result as Promise<void>).catch(() => log({ event: "hook_failed", id }));
      }
    } catch {
      log({ event: "hook_failed", id });
    }
  }

  /** Replace the subject or the preheader with a typed one: recorded, and every check runs again. */
  function changeField(
    id: string,
    field: "subject" | "preheader",
    value: string,
  ): Promise<{ change: InputChange; verdict: Verdict }> {
    return withLock(id, async () => {
      const s = await load(id);
      const fail = (message: string): never => {
        throw new ServiceError(400, { error: "invalid_input", fields: ["value"], message });
      };
      if (!s.complete) {
        fail(`The check is still running. Wait for it to finish, then change the ${field}.`);
      }
      const problem = typeof value === "string" ? validateLine(value, field) : "Type a value.";
      if (problem !== undefined) fail(problem);
      const after = value.trim();
      const before = s.input[field] ?? null;
      if (after === before) fail(`That is already the ${field}.`);
      const change: InputChange = {
        field,
        before,
        after,
        at: new Date(now()).toISOString(),
      };
      s.input = { ...s.input, [field]: after };
      delete s.rundown;
      s.inputChanges = [...(s.inputChanges ?? []), change];
      rerun(s);
      await storage.save(s);
      return { change, verdict: s.verdict as Verdict };
    });
  }

  async function pipeline(id: string, startedAt: number): Promise<void> {
    let current: StageName = "parse";
    // A queue may hand the same job over twice. Only the first start runs; the check and the claim
    // happen under the lock, so two starts can not both get through.
    const claimed = await withLock(id, async () => {
      const s = await load(id);
      if (s.stages.parse.state !== "pending") return false;
      s.stages.parse = { state: "running" };
      await storage.save(s);
      return true;
    }).catch(() => false);
    if (!claimed) return;
    try {
      const t0 = now();
      await setStage(id, "parse", { state: "running" });
      const base = await load(id);
      await setStage(id, "parse", { state: "done", ms: now() - t0 });

      // static: every deterministic check that needs no network
      current = "static";
      const t1 = now();
      await setStage(id, "static", { state: "running" });
      const staticFindings = await withLock(id, async () => {
        const s = await load(id);
        s.links = [];
        rerun(s);
        await storage.save(s);
        return { findings: s.findings, verdict: s.verdict as Verdict };
      });
      await emit(id, { type: "findings", data: { findings: staticFindings.findings } });
      await emit(id, { type: "verdict", data: staticFindings.verdict });
      await setStage(id, "static", { state: "done", ms: now() - t1 });

      // links
      current = "links";
      const requests = linkRequestsFor({
        html: base.input.html,
        ...(base.input.subject !== undefined ? { subject: base.input.subject } : {}),
        ...(base.input.preheader !== undefined ? { preheader: base.input.preheader } : {}),
        brand: brandOf(base),
        profile: profileOf(base),
      });
      if (checker.mode === "off" || requests.length === 0) {
        await setStage(id, "links", { state: "skipped", ms: 0 });
      } else {
        const t2 = now();
        const total = requests.length;
        let finished = 0;
        await setStage(id, "links", { state: "running", progress: { done: 0, total } });
        // one chain, so link and progress events keep the order the results arrived in
        let chain: Promise<void> = Promise.resolve();
        const results = await checker.check(requests, {
          onResult: (r: LinkResult) => {
            finished += 1;
            const done = finished;
            chain = chain
              .then(() => emit(id, { type: "link", data: r }))
              .then(() =>
                emit(id, {
                  type: "stage",
                  data: { name: "links", state: "running", progress: { done, total } },
                }),
              );
          },
        });
        await chain;

        const before = new Map(staticFindings.findings.map((f) => [f.id, f]));
        const after = await withLock(id, async () => {
          const s = await load(id);
          s.links = results;
          s.stages.links = { state: "done", progress: { done: total, total }, ms: now() - t2 };
          rerun(s);
          await storage.save(s);
          return { findings: s.findings, verdict: s.verdict as Verdict };
        });
        const changed = after.findings.filter((f) => !sameJson(f, before.get(f.id)));
        if (changed.length > 0) await emit(id, { type: "findings", data: { findings: changed } });
        if (!sameJson(after.verdict, staticFindings.verdict)) {
          await emit(id, { type: "verdict", data: after.verdict });
        }
        await emit(id, {
          type: "stage",
          data: {
            name: "links",
            state: "done",
            progress: { done: total, total },
            ms: now() - t2,
          },
        });
      }

      // advisory stage: no model in Phase 1 (ADR-006), so it reads "skipped"; if a provider is
      // ever configured its answer is validated, capped at warning and kept out of the verdict
      current = "llm";
      if (!deps.advisory) {
        await setStage(id, "llm", { state: "skipped", ms: 0 });
      } else {
        const t3 = now();
        await setStage(id, "llm", { state: "running" });
        const snap = await load(id);
        const shown = snap.state?.current ?? snap.input.html;
        const request = {
          html: shown,
          ...(snap.input.subject !== undefined ? { subject: snap.input.subject } : {}),
          ...(snap.input.preheader !== undefined ? { preheader: snap.input.preheader } : {}),
        };
        const timeout = { timeoutMs: deps.advisoryTimeoutMs ?? 20_000 };
        const tasks = new Set(deps.advisoryTasks ?? ["review", "explain"]);
        const noReview: AdvisoryResult = {
          state: "skipped",
          findings: [],
          dropped: 0,
          reason: "no-provider",
        };
        const noExplain: ExplainerResult = {
          state: "skipped",
          explanations: [],
          dropped: 0,
          reason: "no-provider",
        };
        const digest = rundownDigest(snap, shown);
        // the tasks are independent: ask for the ones that are switched on at once
        const [result, explained, rundown] = await Promise.all([
          tasks.has("review") ? runAdvisory(deps.advisory, request, timeout) : noReview,
          tasks.has("explain") ? runExplainer(deps.advisory, request, timeout) : noExplain,
          tasks.has("rundown")
            ? runRundown(deps.advisory, request, digest.items, digest.verdict, timeout)
            : ({ state: "skipped", reason: "no-provider" } as RundownResult),
        ]);
        log({
          event: "advisory",
          id,
          state: result.state,
          count: result.findings.length,
          dropped: result.dropped,
          explained: explained.explanations.length,
          ...(result.reason ? { reason: result.reason } : {}),
          ...(result.status !== undefined ? { status: result.status } : {}),
          ...(explained.reason ? { explainReason: explained.reason } : {}),
          ...(explained.status !== undefined ? { explainStatus: explained.status } : {}),
          rundown: rundown.state,
          ...(rundown.reason && tasks.has("rundown") ? { rundownReason: rundown.reason } : {}),
          ...(rundown.status !== undefined ? { rundownStatus: rundown.status } : {}),
        });
        if (rundown.state === "done" && rundown.text) {
          const text = rundown.text;
          // it describes the findings as they were; drop it if a person changed anything meanwhile
          await withLock(id, async () => {
            const s = await load(id);
            const unchanged =
              (s.state?.current ?? s.input.html) === shown &&
              s.overrides.length === snap.overrides.length &&
              s.input.subject === snap.input.subject;
            if (!unchanged) return;
            s.rundown = { text };
            await storage.save(s);
            await emit(id, { type: "rundown", data: { text } });
          });
        }
        if (explained.explanations.length > 0) {
          // the explanations point into the text the model was shown; drop them if it changed
          await withLock(id, async () => {
            const s = await load(id);
            if ((s.state?.current ?? s.input.html) !== shown) return [];
            s.explanations = explained.explanations;
            await storage.save(s);
            // announced under the same lock, so a fix cannot slip in between the save and the event
            await emit(id, {
              type: "explanations",
              data: { explanations: explained.explanations },
            });
            return explained.explanations;
          });
        }
        // The answer points into the text the model was shown. If a fix changed that text while
        // it was thinking, the positions are wrong: throw the answer away.
        let kept = result.findings;
        if (kept.length > 0) {
          kept = await withLock(id, async () => {
            const s = await load(id);
            const now = s.state?.current ?? s.input.html;
            const stale = now !== shown;
            if (stale) return [];
            s.advisory = result.findings;
            rerun(s);
            await storage.save(s);
            return result.findings;
          });
          if (kept.length > 0) await emit(id, { type: "findings", data: { findings: kept } });
        }
        await setStage(id, "llm", {
          state:
            (result.state === "done" && (kept.length > 0 || result.findings.length === 0)) ||
            explained.state === "done" ||
            rundown.state === "done"
              ? "done"
              : "skipped",
          ms: now() - t3,
        });
      }
      current = "verdict";
      await setStage(id, "verdict", { state: "done", ms: 0 });
    } catch (err) {
      // the error kind only: a message can quote the email
      log({ event: "stage_failed", id, stage: current, kind: (err as Error).name });
      await setStage(id, current, { state: "failed" }).catch(() => undefined);
    } finally {
      await withLock(id, async () => {
        const s = await load(id);
        s.complete = true;
        await storage.save(s);
      }).catch(() => undefined);
      const elapsedMs = now() - startedAt;
      await emit(id, { type: "complete", data: { elapsedMs } }).catch(() => undefined);
      running.delete(id);
      log({ event: "analysis_complete", id, elapsedMs });
      if (deps.onComplete) await tellHook(id, elapsedMs);
    }
  }

  return {
    async create(request) {
      const brandId = request.brand ?? defaultBrandId;
      if (!brands.has(brandId)) {
        throw new ServiceError(400, { error: "invalid_input", fields: ["brand"] });
      }
      if (!profiles.has(request.profile)) {
        throw new ServiceError(400, { error: "invalid_input", fields: ["profile"] });
      }
      const id = newId();
      const startedAt = now();
      const session: Session = {
        id,
        createdAt: new Date(startedAt).toISOString(),
        input: {
          html: request.html,
          brand: brandId,
          ...(request.subject !== undefined ? { subject: request.subject } : {}),
          ...(request.preheader !== undefined ? { preheader: request.preheader } : {}),
          profile: request.profile,
          llmEnabled: false, // reserved; any advisory provider is set up on the server, never per request
        },
        stages: Object.fromEntries(STAGES.map((n) => [n, { state: "pending" }])) as Record<
          StageName,
          StageState
        >,
        links: [],
        overrides: [],
        state: null,
        findings: [],
        verdict: null,
        ranking: [],
        complete: false,
      };
      await storage.create(session);
      running.add(id);
      log({ event: "analysis_created", id });
      // the queue decides when it runs; a queue that refuses the job must not leave it "running" forever
      let queued: Promise<void>;
      try {
        queued = queue.enqueue(() => pipeline(id, startedAt));
      } catch (e) {
        queued = Promise.reject(e); // a queue that throws at once is a queue that refused
      }
      const done = queued.catch(async () => {
        log({ event: "queue_failed", id });
        // only if the analysis did not already finish: a lost acknowledgement must not undo a result
        const unfinished = await withLock(id, async () => {
          const s = await load(id);
          if (s.complete) return false;
          s.stages.parse = { state: "failed" };
          s.complete = true;
          await storage.save(s);
          return true;
        }).catch(() => false);
        if (!unfinished) return;
        await emit(id, { type: "complete", data: { elapsedMs: now() - startedAt } }).catch(
          () => undefined,
        );
        running.delete(id);
      });
      return { id, done };
    },

    async get(id) {
      return toAnalysis(await load(id));
    },

    async events(id, afterSeq) {
      await load(id);
      return storage.events(id, afterSeq);
    },

    isRunning: (id) => running.has(id),

    subscribe(id, listener) {
      const set = listeners.get(id) ?? new Set<() => void>();
      set.add(listener);
      listeners.set(id, set);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(id);
      };
    },

    setOverride: (id, findingId, note) =>
      withLock(id, async () => {
        const s = await load(id);
        const target = s.findings.find((f) => f.id === findingId && f.status !== "resolved");
        if (!target) throw notFound();
        if (target.source === "llm") {
          // an AI note never affects the verdict, so there is nothing to mark OK
          throw new ServiceError(400, { error: "invalid_input", fields: ["findingId"] });
        }
        if (note.trim() === "") {
          throw new ServiceError(400, { error: "invalid_input", fields: ["note"] });
        }
        s.overrides = addOverride(s.overrides, findingId, note, new Date(now()).toISOString());
        delete s.rundown;
        rerun(s);
        await storage.save(s);
        return {
          verdict: s.verdict as Verdict,
          finding: s.findings.find((f) => f.id === findingId) as Finding,
        };
      }),

    clearOverride: (id, findingId) =>
      withLock(id, async () => {
        const s = await load(id);
        if (!s.overrides.some((o) => o.findingId === findingId)) throw notFound();
        s.overrides = clearOverride(s.overrides, findingId);
        delete s.rundown;
        rerun(s);
        const finding = s.findings.find((f) => f.id === findingId);
        if (!finding) throw notFound(); // the finding no longer exists
        await storage.save(s);
        return { verdict: s.verdict as Verdict, finding };
      }),

    async listPatches(id, state) {
      const s = await load(id);
      return (s.state?.patches ?? [])
        .filter((p) => state === undefined || p.state === state)
        .map((p) => ({ ...p, preview: { before: p.expected, after: p.replacement } }));
    },

    changeSubject: (id, value) => changeField(id, "subject", value),
    changePreheader: (id, value) => changeField(id, "preheader", value),

    autoFixes: (id) =>
      withLock(id, async () => {
        const s = await load(id);
        if (!s.complete) {
          throw new ServiceError(400, {
            error: "invalid_input",
            message: "The check is still running. Wait for it to finish, then use Auto fixes.",
          });
        }
        if (!s.state) throw notFound();
        const state = s.state;
        // a finding that already has an ordinary automatic fix keeps it; this is for the others
        const waiting = new Set(
          state.patches
            .filter((p) => p.state === "proposed" && !p.id.startsWith("g-"))
            .map((p) => p.id),
        );
        const candidates = s.findings.filter((f) => !f.patchIds.some((pid) => waiting.has(pid)));
        const built = buildAutoFixes(
          parse(state.current, profileOf(s)),
          candidates,
          {
            brand: brandOf(s),
            profile: profileOf(s),
            ...(s.input.subject !== undefined ? { subject: s.input.subject } : {}),
          },
          state,
        );
        let patches = [...state.patches];
        const proposed: Patch[] = [];
        const skipped = [...built.skipped];
        const left = (p: Patch, reason: string): void =>
          void skipped.push({
            findingId: p.findingId,
            ruleId: s.findings.find((f) => f.id === p.findingId)?.ruleId ?? "",
            reason,
          });
        for (const p of built.patches) {
          if (violatesProtection(p, state.regions)) {
            left(p, "That part of the email is protected code, so it is left to a person.");
            continue;
          }
          const live = patches.find(
            (x) => x.state === "proposed" && x.findingId === p.findingId && x.id.startsWith("g-"),
          );
          if (live) {
            // the person's own typed value (or an earlier suggestion) stands
            if (live.id === p.id) proposed.push(live);
            else left(p, "A fix you typed is already waiting for this one.");
            continue;
          }
          const existing = patches.find((x) => x.id === p.id);
          if (existing?.state === "applied") continue;
          if (existing && existing.state !== "proposed") {
            // the person dismissed it (or it went stale): Auto fixes does not bring it back
            left(p, "You dismissed this suggestion, so it is left for you.");
            continue;
          }
          const clash = patches.find(
            (x) => x.state === "proposed" && x.id !== p.id && x.start < p.end && p.start < x.end,
          );
          if (clash) {
            left(
              p,
              "Another fix that is already waiting touches the same text. Apply or dismiss that one first.",
            );
            continue;
          }
          patches = existing ? patches.map((x) => (x.id === p.id ? p : x)) : [...patches, p];
          proposed.push(p);
        }
        s.state = { ...state, patches };
        await storage.save(s);
        return {
          proposed: proposed.map((p) => ({
            ...p,
            preview: { before: p.expected, after: p.replacement },
          })),
          skipped,
          record: effectiveSampleRecord(brandOf(s)),
        };
      }),

    proposeGuidedFix: (id, findingId, value) =>
      withLock(id, async () => {
        const s = await load(id);
        if (!s.state) throw notFound();
        const finding = s.findings.find((f) => f.id === findingId && f.status === "open");
        if (!finding) throw notFound();
        if (guidedKindOf(finding) === undefined) {
          throw new ServiceError(400, { error: "invalid_input", fields: ["findingId"] });
        }
        // an AI note points into the text the model saw. That is only the original text while no fix
        // has been applied (applying one clears the notes), so never trust one after that.
        if (finding.source === "llm" && s.state.applied.length > 0) {
          throw new ServiceError(400, {
            error: "invalid_input",
            fields: ["findingId"],
            message: "That AI note is out of date because a fix was applied after it was written.",
          });
        }
        const built = buildGuidedPatch(
          parse(s.state.current, profileOf(s)),
          finding,
          value,
          s.state,
          profileOf(s),
        );
        if (!built.ok) {
          throw new ServiceError(400, {
            error: "invalid_input",
            fields: ["value"],
            message: built.message,
          });
        }
        if (violatesProtection(built.patch, s.state.regions)) {
          throw new ServiceError(400, {
            error: "invalid_input",
            fields: ["value"],
            message: "That part of the email is protected code, so it can not be replaced here.",
          });
        }
        // one live proposal per finding: an older typed value is dismissed, the same value is reused
        const patch = built.patch;
        const kept = s.state.patches.map((p) =>
          p.state === "proposed" &&
          p.findingId === finding.id &&
          p.id.startsWith("g-") &&
          p.id !== patch.id
            ? { ...p, state: "dismissed" as const, note: "Replaced by a newer value." }
            : p,
        );
        const existing = kept.find((p) => p.id === patch.id);
        if (existing?.state === "applied") {
          throw new ServiceError(400, {
            error: "invalid_input",
            fields: ["value"],
            message:
              "That value was already applied, but the check still flags it. Try a different value.",
          });
        }
        const patches = !existing
          ? [...kept, patch]
          : existing.state === "proposed"
            ? kept
            : kept.map((p) => (p.id === patch.id ? patch : p));
        s.state = { ...s.state, patches };
        await storage.save(s);
        const live = patches.find((p) => p.id === patch.id) as Patch;
        return { ...live, preview: { before: live.expected, after: live.replacement } };
      }),

    applyPatches: (id, patchIds) =>
      withLock(id, async () => {
        const s = await load(id);
        if (!s.state) throw notFound();
        const result = applyPatches(s.state, patchIds);
        if (result.rejected.some((r) => r.reason === "unknown-patch")) throw notFound();
        const rejected = result.rejected.map((r) => ({ patchId: r.patchId, reason: r.reason }));
        if (result.applied.length === 0) {
          throw new ServiceError(409, {
            error: "patch_conflict",
            conflictsWith: [...new Set(result.rejected.flatMap((r) => r.conflictsWith ?? []))],
            rejected,
          });
        }
        s.state = result.state;
        s.advisory = []; // their positions were in the text before this fix
        s.explanations = [];
        delete s.rundown;
        rerun(s);
        await storage.save(s);
        return {
          applied: result.applied,
          rejected,
          currentHtml: (s.state as NonNullable<Session["state"]>).current,
          patches: [...(s.state as NonNullable<Session["state"]>).patches],
          findings: s.findings,
          verdict: s.verdict as Verdict,
        };
      }),

    dismissPatch: (id, patchId) =>
      withLock(id, async () => {
        const s = await load(id);
        const patch = s.state?.patches.find((p) => p.id === patchId);
        if (!s.state || !patch) throw notFound();
        if (patch.state !== "proposed") {
          throw new ServiceError(409, {
            error: "patch_conflict",
            rejected: [{ patchId, reason: "not-proposed" }],
          });
        }
        s.state = dismissPatch(s.state, patchId);
        await storage.save(s);
        return s.state.patches.find((p) => p.id === patchId) as Patch;
      }),

    async exportHtml(id) {
      return renderReport(toAnalysis(await load(id)));
    },

    health: () => ({
      version: VERSION,
      linkCheckMode: checker.mode,
      storageMode: storage.mode,
      aiDemo: deps.advisory !== undefined,
    }),

    listBrands: () =>
      [...brands.keys()].sort().map((id) => ({ id, isDefault: id === defaultBrandId })),

    listProfiles: () =>
      [...profiles.keys()].sort().map((pid) => ({ id: pid, isDefault: pid === defaultProfileId })),

    listDemoSamples: () => (deps.demoSamples ?? []).map((d) => ({ ...d })),
  };
}
