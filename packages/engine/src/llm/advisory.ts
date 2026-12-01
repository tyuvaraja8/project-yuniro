import { z } from "zod";
import { stableId } from "../checks/helpers.js";
import type { Finding } from "../schema/index.js";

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
  readonly name: "stub" | "local";
  /** Resolve with the model's raw answer (a list of findings); the caller validates it. */
  review(request: AdvisoryRequest, options: { signal: AbortSignal }): Promise<unknown>;
}

export type AdvisoryReason = "no-provider" | "failed" | "timeout" | "invalid-response";

export interface AdvisoryResult {
  state: "done" | "skipped";
  findings: Finding[];
  /** How many answers were thrown away for not passing validation. */
  dropped: number;
  reason?: AdvisoryReason;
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

const skipped = (reason: AdvisoryReason): AdvisoryResult => ({
  state: "skipped",
  findings: [],
  dropped: 0,
  reason,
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

  let raw: unknown;
  try {
    raw = await Promise.race([
      Promise.resolve().then(() => provider.review(request, { signal: controller.signal })),
      deadline,
    ]);
  } catch {
    return skipped(timedOut ? "timeout" : "failed");
  } finally {
    clearTimeout(timer);
  }

  try {
    return validate(raw, request);
  } catch {
    return skipped("invalid-response"); // a hostile answer (throwing getters, proxies) is just a bad answer
  }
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
