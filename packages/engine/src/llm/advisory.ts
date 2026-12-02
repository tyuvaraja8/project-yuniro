import { z } from "zod";
import { stableId } from "../checks/helpers.js";
import type { Explanation, Finding } from "../schema/index.js";
import { NotDemoSampleError, type RundownItem, type RundownVerdict } from "./demo.js";

/**
 * The advisory seam (SPEC section 10, ADR-006). Phase 1 ships with no model, so the stage reads
 * "skipped". If a locally hosted model is ever approved it plugs in here, and everything it says
 * is treated as data: validated, span-checked, capped at warning and kept away from the verdict.
 * This module opens no connection; a future local provider would reach loopback through the
 * network module.
 */

export interface AdvisoryRequest {
  /** The text findings must point into. */
  html: string;
  subject?: string;
  preheader?: string;
}

export interface AdvisoryProvider {
  readonly name: "stub" | "local" | "hosted-demo";
  /** Resolve with the model's raw answer (a list of findings); the caller validates it. */
  review(request: AdvisoryRequest, options: { signal: AbortSignal }): Promise<unknown>;
  /** Optional: raw plain-English explanations of AMPscript spans; the caller validates them. */
  explain?(request: AdvisoryRequest, options: { signal: AbortSignal }): Promise<unknown>;
  /** Optional: a short plain-English rundown of the findings (raw; the caller validates it). */
  rundown?(request: RundownRequest, options: { signal: AbortSignal }): Promise<unknown>;
}

/** The email content (for the demo gate only) plus the findings digest the model actually sees. */
export interface RundownRequest extends AdvisoryRequest {
  items: readonly RundownItem[];
  verdict: RundownVerdict;
}

export type AdvisoryReason =
  "no-provider" | "failed" | "timeout" | "invalid-response" | "not-demo-sample" | "nothing-to-say";

export interface AdvisoryResult {
  state: "done" | "skipped";
  findings: Finding[];
  /** How many answers were thrown away for not passing validation. */
  dropped: number;
  reason?: AdvisoryReason;
  /** The HTTP status when a hosted call was refused (a number only; never the reply or the error text). */
  status?: number;
}

export interface AdvisoryOptions {
  timeoutMs: number;
}

const MAX_FINDINGS = 50;
const MAX_MESSAGE = 500;

const RawFindingSchema = z.object({
  ruleId: z.string().optional(),
  message: z.string().min(1),
  span: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }),
  confidence: z.enum(["high", "medium", "low"]),
});

const RawExplanationSchema = z.object({
  span: z.object({ start: z.number().int().nonnegative(), end: z.number().int().nonnegative() }),
  text: z.string().trim().min(1),
});

/** A provider that returns recorded responses; used by tests and as the default seam. */
export function createStubProvider(
  response: unknown | ((request: AdvisoryRequest) => unknown),
): AdvisoryProvider {
  return {
    name: "stub",
    review: async (request) =>
      typeof response === "function"
        ? (response as (r: AdvisoryRequest) => unknown)(request)
        : response,
  };
}

const skipped = (reason: AdvisoryReason, status?: number): AdvisoryResult => ({
  state: "skipped",
  findings: [],
  dropped: 0,
  reason,
  ...(status !== undefined ? { status } : {}),
});

/**
 * Ask the provider and validate its answer. This never throws and never carries a provider's error
 * text along: a failed, slow or malformed call just makes the stage "skipped".
 */
export async function runAdvisory(
  provider: AdvisoryProvider | undefined,
  request: AdvisoryRequest,
  options: AdvisoryOptions,
): Promise<AdvisoryResult> {
  if (!provider) return skipped("no-provider");
  const called = await callWithDeadline((signal) => provider.review(request, { signal }), options);
  if (called.failure) return skipped(called.failure, called.status);
  try {
    return validate(called.raw, request);
  } catch {
    return skipped("invalid-response"); // a hostile answer (throwing getters, proxies) is just a bad answer
  }
}

type Called = { raw: unknown; failure?: undefined } | { failure: AdvisoryReason; status?: number };

/** A plain HTTP error code, or nothing: error text is never carried along. */
function statusOf(err: unknown): number | undefined {
  try {
    const s = (err as { status?: unknown } | null)?.status;
    return typeof s === "number" && Number.isInteger(s) && s >= 100 && s <= 599 ? s : undefined;
  } catch {
    return undefined;
  }
}

async function callWithDeadline(
  call: (signal: AbortSignal) => Promise<unknown>,
  options: AdvisoryOptions,
): Promise<Called> {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("timeout"));
    }, options.timeoutMs);
  });
  try {
    const raw = await Promise.race([
      Promise.resolve().then(() => call(controller.signal)),
      deadline,
    ]);
    return { raw };
  } catch (err) {
    if (timedOut) return { failure: "timeout" };
    if (err instanceof NotDemoSampleError) return { failure: "not-demo-sample" };
    const status = statusOf(err);
    return { failure: "failed", ...(status !== undefined ? { status } : {}) };
  } finally {
    clearTimeout(timer);
  }
}

export interface ExplainerResult {
  state: "done" | "skipped";
  explanations: Explanation[];
  dropped: number;
  reason?: AdvisoryReason;
  /** The HTTP status when a hosted call was refused (a number only). */
  status?: number;
}

const MAX_EXPLANATIONS = 12;
const MAX_EXPLANATION_TEXT = 600;

const skippedExplain = (reason: AdvisoryReason, dropped = 0, status?: number): ExplainerResult => ({
  state: "skipped",
  explanations: [],
  dropped,
  reason,
  ...(status !== undefined ? { status } : {}),
});

/** An AMPscript span is exactly ONE `%%[ ... ]%%` block or ONE `%%= ... =%%` call, nothing else. */
function isAmpscriptSpan(text: string): boolean {
  if (text.length < 6) return false;
  const one = (open: string, close: string): boolean =>
    text.startsWith(open) &&
    text.endsWith(close) &&
    text.indexOf(close, open.length) === text.length - close.length && // no earlier closer
    text.indexOf(open, open.length) < 0; // no second opener
  return one("%%[", "]%%") || one("%%=", "=%%");
}

/**
 * Ask for plain-English explanations of AMPscript and keep only the ones that point at a real
 * AMPscript block or call in the text. Like the review, this never throws and never carries a
 * provider's error text; a bad answer just makes the stage "skipped".
 */
export async function runExplainer(
  provider: AdvisoryProvider | undefined,
  request: AdvisoryRequest,
  options: AdvisoryOptions,
): Promise<ExplainerResult> {
  if (!provider || !provider.explain) return skippedExplain("no-provider");
  const explain = provider.explain.bind(provider);
  const called = await callWithDeadline((signal) => explain(request, { signal }), options);
  if (called.failure) return skippedExplain(called.failure, 0, called.status);
  try {
    return validateExplanations(called.raw, request);
  } catch {
    return skippedExplain("invalid-response");
  }
}

function validateExplanations(raw: unknown, request: AdvisoryRequest): ExplainerResult {
  if (!Array.isArray(raw)) return skippedExplain("invalid-response");
  const explanations: Explanation[] = [];
  let dropped = 0;
  const seen = new Set<string>();
  for (const item of raw) {
    const parsed = RawExplanationSchema.safeParse(item);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    const { span } = parsed.data;
    const text = request.html.slice(span.start, span.end);
    if (span.end <= span.start || span.end > request.html.length || !isAmpscriptSpan(text)) {
      dropped += 1;
      continue;
    }
    const key = `${span.start}:${span.end}`;
    if (seen.has(key) || explanations.length >= MAX_EXPLANATIONS) {
      dropped += 1;
      continue;
    }
    seen.add(key);
    const message =
      parsed.data.text.length > MAX_EXPLANATION_TEXT
        ? `${parsed.data.text.slice(0, MAX_EXPLANATION_TEXT - 1)}…`
        : parsed.data.text;
    explanations.push({
      id: stableId("LLM-EXPLAIN", span.start, span.end, message),
      span,
      text: message,
      source: "llm",
    });
  }
  if (raw.length > 0 && explanations.length === 0) {
    return skippedExplain("invalid-response", dropped);
  }
  return { state: "done", explanations, dropped };
}

function validate(raw: unknown, request: AdvisoryRequest): AdvisoryResult {
  if (!Array.isArray(raw)) return skipped("invalid-response");

  const findings: Finding[] = [];
  let dropped = 0;
  for (const item of raw) {
    const parsed = RawFindingSchema.safeParse(item);
    if (!parsed.success) {
      dropped += 1;
      continue;
    }
    const { span, confidence } = parsed.data;
    if (span.end <= span.start || span.end > request.html.length) {
      dropped += 1; // not an exact span of the HTML
      continue;
    }
    if (findings.length >= MAX_FINDINGS) {
      dropped += 1;
      continue;
    }
    const ruleId = /^LLM-[A-Z0-9-]{1,40}$/.test(parsed.data.ruleId ?? "")
      ? (parsed.data.ruleId as string)
      : "LLM-NOTE";
    const message =
      parsed.data.message.length > MAX_MESSAGE
        ? `${parsed.data.message.slice(0, MAX_MESSAGE - 1)}…`
        : parsed.data.message;
    findings.push({
      id: stableId(ruleId, span.start, span.end, message),
      ruleId,
      category: "content",
      severity: "warning", // capped: a model can never raise a blocker
      source: "llm",
      confidence,
      span,
      message,
      patchIds: [], // suggested fixes are not accepted in Phase 1
      status: "open",
    });
  }
  // an answer in which nothing at all was usable counts as a failed call; an empty list is a
  // legitimate "no concerns"
  if (raw.length > 0 && findings.length === 0) {
    return { state: "skipped", findings: [], dropped, reason: "invalid-response" };
  }
  return { state: "done", findings, dropped };
}

export interface RundownResult {
  state: "done" | "skipped";
  /** Plain text, at most 700 characters, with no markup characters. */
  text?: string;
  reason?: AdvisoryReason;
  status?: number;
}

const MAX_RUNDOWN_TEXT = 700;

/**
 * Ask for the short rundown of the findings and keep it only if it is plain text. It never throws and
 * never carries the provider's error text; anything else makes the stage "skipped". Nothing in it can
 * touch the verdict or the HTML.
 */
export async function runRundown(
  provider: AdvisoryProvider | undefined,
  content: AdvisoryRequest,
  items: readonly RundownItem[],
  verdict: RundownVerdict,
  options: AdvisoryOptions,
): Promise<RundownResult> {
  if (!provider || !provider.rundown) return { state: "skipped", reason: "no-provider" };
  if (items.length === 0) return { state: "skipped", reason: "nothing-to-say" };
  const rundown = provider.rundown.bind(provider);
  const called = await callWithDeadline(
    (signal) => rundown({ ...content, items, verdict }, { signal }),
    options,
  );
  if (called.failure) {
    return {
      state: "skipped",
      reason: called.failure,
      ...(called.status !== undefined ? { status: called.status } : {}),
    };
  }
  try {
    const first = Array.isArray(called.raw) ? called.raw[0] : undefined;
    if (typeof first !== "string") return { state: "skipped", reason: "invalid-response" };
    const text = first
      .replace(/[<>]/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, MAX_RUNDOWN_TEXT)
      .trim();
    return text === "" ? { state: "skipped", reason: "invalid-response" } : { state: "done", text };
  } catch {
    return { state: "skipped", reason: "invalid-response" };
  }
}
