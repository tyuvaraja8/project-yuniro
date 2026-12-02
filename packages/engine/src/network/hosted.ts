import type { AdvisoryProvider, AdvisoryRequest } from "../llm/advisory.js";
import {
  buildExplainMessages,
  buildReviewMessages,
  buildRundownMessages,
  locateQuote,
  parseModelJson,
  type ChatMessage,
  type DemoGate,
} from "../llm/demo.js";

/**
 * The hosted-model client for demo mode (ADR-006, amended 2026-12-02). This is the only code that
 * may call a hosted model, and it is one `fetch`. Three rules are enforced right here, before any
 * request exists:
 *
 *   1. the content must be exactly a shipped synthetic sample (the gate), or nothing is built;
 *   2. the key goes in one header, and is never put in a body, a log or an error message;
 *   3. a failure says only "the demo model call failed" plus a status number: never the reply
 *      body, never the email.
 */

export interface HostedDemoSettings {
  baseUrl: string;
  /** In the order to try them. */
  models: readonly string[];
  /** The whole advisory stage (the caller enforces it). */
  timeoutMs: number;
  /** How long each model gets before the next is asked (default 10 s). */
  modelTimeoutMs?: number;
}

/** Why a try gave nothing usable. */
export type HostedFailure =
  | "status" // the service answered with an error code (see `status`)
  | "timeout" // the model used up its own time budget
  | "no-connection" // the request never got an answer
  | "bad-reply" // an answer came, but it was not a list the demo can read
  | "too-large"
  | "cancelled";

/** One try of one model: which, whether it gave a usable answer, and why not if it did not. */
export interface HostedAttempt {
  model: string;
  ok: boolean;
  status?: number;
  reason?: HostedFailure;
}

/** A short look at one reply, for debugging the demo (synthetic samples only). Opt-in. */
export interface HostedReply {
  model: string;
  /** Size of the whole HTTP reply body, in characters. */
  chars: number;
  /** The model's text, cut to 400 characters; or a note when there was no text. */
  preview: string;
  /** Why the model stopped (`stop`, `length`, ...), when it said. */
  finish?: string;
}

const PREVIEW_CHARS = 400;

/** An error that carries only a kind and, for a refusal, the HTTP status: never the reply body. */
const failure = (kind: HostedFailure, message: string, extra: { status?: number } = {}): Error =>
  Object.assign(new Error(message), { kind, ...extra });

export interface HostedDemoOptions {
  config: HostedDemoSettings;
  /** Read from the OPENROUTER_API_KEY environment variable by the caller; never from a file. */
  apiKey: string;
  gate: DemoGate;
  /** Tests pass a stand-in; the real one is the global fetch. */
  fetchImpl?: typeof fetch;
  /** Told after each try (model name, outcome, status). Never receives content or the key. */
  onAttempt?: (attempt: HostedAttempt) => void;
  /** Told a short preview of each reply. Off unless given; the demo config turns it on for debugging. */
  onReply?: (reply: HostedReply) => void;
}

const MAX_REPLY_CHARS = 200_000;
/** The answer is a short JSON list; reasoning tokens count too, so this leaves room for both. */
const MAX_TOKENS = 2048;

/**
 * Every free model on the demo list is a reasoning model, which thinks before it answers. Ask for
 * low effort and keep the thinking out of the reply, so a short task fits a short time budget.
 */
const requestBody = (model: string, messages: ChatMessage[]): string =>
  JSON.stringify({
    model,
    temperature: 0,
    max_tokens: MAX_TOKENS,
    reasoning: { effort: "low", exclude: true },
    messages,
  });
const DEFAULT_MODEL_MS = 10_000;
const DEFAULT_RETRY_MS = 2000;
const MAX_RETRY_MS = 8000;

/** How long to wait before the one retry: the server's `Retry-After` seconds, within sane limits. */
function retryDelayMs(header: string | null): number {
  const seconds = header === null ? NaN : Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return DEFAULT_RETRY_MS;
  return Math.min(seconds * 1000, MAX_RETRY_MS);
}

/** Wait, but stop at once (with an error) if the caller gives up. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("The demo model call was cancelled."));
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new Error("The demo model call was cancelled."));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

export function createHostedDemoProvider(options: HostedDemoOptions): AdvisoryProvider {
  const { config, gate } = options;
  const apiKey = options.apiKey;
  if (!/^[\x21-\x7e]{8,}$/.test(apiKey)) {
    throw new Error(
      "The demo model needs a valid key in the OPENROUTER_API_KEY environment variable.",
    );
  }
  if (gate.size === 0) {
    throw new Error("The demo model has no synthetic sample to send, so it could never be used.");
  }
  const url = `${config.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const doFetch = options.fetchImpl ?? fetch;

  if (config.models.length === 0) throw new Error("The demo model list is empty.");
  const modelMs = config.modelTimeoutMs ?? DEFAULT_MODEL_MS;

  const post = async (
    model: string,
    messages: ChatMessage[],
    signal: AbortSignal,
  ): Promise<Response> => {
    try {
      return await doFetch(url, {
        method: "POST",
        redirect: "error", // a reply may never send the key or the content somewhere else
        signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: requestBody(model, messages),
      });
    } catch {
      throw failure("no-connection", "The demo model call failed (no connection).");
    }
  };

  /** One model, one answer as text. Only the last model is retried after a 429 (the others are skipped). */
  async function askModel(
    model: string,
    messages: ChatMessage[],
    signal: AbortSignal,
    retryOn429: boolean,
  ): Promise<string> {
    let response = await post(model, messages, signal);
    if (response.status === 429 && retryOn429) {
      // Free models are throttled. Wait as long as the server asks (at most a few seconds) and try
      // once more; a second refusal is final, so a busy model can never make this loop.
      void response.body?.cancel().catch(() => undefined);
      await pause(retryDelayMs(response.headers.get("retry-after")), signal);
      response = await post(model, messages, signal);
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      // only the number is kept, so a caller can log it; the reply body is never read or passed on
      throw failure("status", `The demo model call failed (status ${response.status}).`, {
        status: response.status,
      });
    }
    const text = await response.text();
    if (text.length > MAX_REPLY_CHARS) {
      throw failure("too-large", "The demo model reply was too large.");
    }
    let content: unknown;
    let finish: string | undefined;
    try {
      const body = JSON.parse(text) as {
        choices?: Array<{ finish_reason?: unknown; message?: { content?: unknown } }>;
      };
      content = body.choices?.[0]?.message?.content;
      const f = body.choices?.[0]?.finish_reason;
      if (typeof f === "string") finish = f.slice(0, 40);
    } catch {
      options.onReply?.({
        model,
        chars: text.length,
        preview: "(the reply was not valid JSON)",
      });
      throw failure("bad-reply", "The demo model reply was not understood.");
    }
    options.onReply?.({
      model,
      chars: text.length,
      preview:
        typeof content === "string" && content !== ""
          ? content.slice(0, PREVIEW_CHARS)
          : "(the model sent no text)",
      ...(finish !== undefined ? { finish } : {}),
    });
    if (typeof content !== "string") {
      throw failure("bad-reply", "The demo model reply was not understood.");
    }
    return content;
  }

  /**
   * Ask the models in order and return the first usable list. A model that errors, is throttled, runs
   * past its own budget or answers with something that is not a list is skipped for the next. If the
   * caller gives up, nothing further is asked. When every model fails, the last failure is thrown.
   */
  async function askList(messages: ChatMessage[], signal: AbortSignal): Promise<unknown[]> {
    let last: unknown = new Error("The demo model call failed.");
    for (let i = 0; i < config.models.length; i++) {
      if (signal.aborted) throw new Error("The demo model call was cancelled.");
      const model = config.models[i] as string;
      const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(modelMs)]);
      try {
        const content = await askModel(
          model,
          messages,
          attemptSignal,
          i === config.models.length - 1,
        );
        const items = parseModelJson(content);
        if (items === undefined) {
          throw failure("bad-reply", "The demo model reply was not understood.");
        }
        options.onAttempt?.({ model, ok: true });
        return items;
      } catch (err) {
        const status = (err as { status?: unknown } | null)?.status;
        const kind = (err as { kind?: unknown } | null)?.kind;
        const timedOut =
          attemptSignal.aborted &&
          !signal.aborted &&
          (attemptSignal.reason as { name?: string } | undefined)?.name === "TimeoutError";
        const reason: HostedFailure = signal.aborted
          ? "cancelled"
          : timedOut
            ? "timeout"
            : typeof kind === "string"
              ? (kind as HostedFailure)
              : "no-connection";
        options.onAttempt?.({
          model,
          ok: false,
          ...(typeof status === "number" ? { status } : {}),
          reason,
        });
        last = err;
        if (signal.aborted) throw err;
      }
    }
    throw last;
  }

  /** The gate is checked on every call, first, so nothing is ever built for other content. */
  const guard = (request: AdvisoryRequest): void => gate.assert(request);

  return {
    name: "hosted-demo",

    async review(request, { signal }) {
      guard(request);
      const items = await askList(buildReviewMessages(request), signal);
      const found: unknown[] = [];
      for (const item of items) {
        const i = item as { quote?: unknown; message?: unknown; confidence?: unknown } | null;
        const span = locateQuote(request.html, i?.quote);
        if (span === null) continue; // the model quoted something that is not in the email
        found.push({ span, message: i?.message, confidence: i?.confidence });
      }
      return found;
    },

    async rundown(request, { signal }) {
      guard(request); // the content must be a shipped sample, even though only the findings are sent
      return askList(buildRundownMessages(request.items, request.verdict), signal);
    },

    async explain(request, { signal }) {
      guard(request);
      const items = await askList(buildExplainMessages(request), signal);
      const found: unknown[] = [];
      for (const item of items) {
        const i = item as { quote?: unknown; text?: unknown } | null;
        const span = locateQuote(request.html, i?.quote);
        if (span === null) continue;
        found.push({ span, text: i?.text });
      }
      return found;
    },
  };
}

// ---- probe: time each model on a trivial prompt, so a slow or dead one can be told apart ----

export interface ProbeOptions {
  baseUrl: string;
  models: readonly string[];
  apiKey: string;
  /** Per model (default 60 s: long enough to see how slow a model really is). */
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface ProbeResult {
  model: string;
  ok: boolean;
  /** Milliseconds from sending the request to the end of the reply (or to giving up). */
  ms: number;
  status?: number;
  reason?: HostedFailure;
  finish?: string;
  /** Tokens the model wrote (including any thinking), when it said. */
  tokens?: number;
  /** The model sent thinking but no answer. */
  thought?: boolean;
  preview?: string;
}

const PROBE_PROMPT = "Reply with exactly one word: OK";
const KEY_PATTERN = /^[!-~]{8,}$/;

/**
 * One trivial request per model, in order, with a generous time limit. It sends no email content
 * (only a fixed one-line prompt), so it needs no demo gate. It is the quickest way to learn which
 * models answer at all and how long they take.
 */
export async function probeHostedModels(options: ProbeOptions): Promise<ProbeResult[]> {
  if (!KEY_PATTERN.test(options.apiKey)) {
    throw new Error("The probe needs a valid key in the OPENROUTER_API_KEY environment variable.");
  }
  const url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const doFetch = options.fetchImpl ?? fetch;
  const results: ProbeResult[] = [];
  for (const model of options.models) {
    const signal = AbortSignal.timeout(options.timeoutMs ?? 60_000);
    const started = Date.now();
    const done = (r: Omit<ProbeResult, "model" | "ms">): void => {
      results.push({ model, ms: Date.now() - started, ...r });
    };
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        redirect: "error",
        signal,
        headers: { "content-type": "application/json", authorization: `Bearer ${options.apiKey}` },
        body: requestBody(model, [{ role: "user", content: PROBE_PROMPT }]),
      });
    } catch {
      done({ ok: false, reason: signal.aborted ? "timeout" : "no-connection" });
      continue;
    }
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      done({ ok: false, status: response.status, reason: "status" });
      continue;
    }
    let text: string;
    try {
      text = await response.text();
    } catch {
      done({ ok: false, reason: signal.aborted ? "timeout" : "no-connection" });
      continue;
    }
    try {
      const body = JSON.parse(text) as {
        choices?: Array<{
          finish_reason?: unknown;
          message?: { content?: unknown; reasoning?: unknown };
        }>;
        usage?: { completion_tokens?: unknown };
      };
      const choice = body.choices?.[0];
      const content = choice?.message?.content;
      const finish =
        typeof choice?.finish_reason === "string" ? choice.finish_reason.slice(0, 40) : undefined;
      const tokens = body.usage?.completion_tokens;
      const extra = {
        ...(finish !== undefined ? { finish } : {}),
        ...(typeof tokens === "number" ? { tokens } : {}),
      };
      if (typeof content === "string" && content.trim() !== "") {
        done({ ok: true, preview: content.trim().slice(0, 60), ...extra });
      } else {
        const thought =
          typeof choice?.message?.reasoning === "string" && choice.message.reasoning !== "";
        done({ ok: false, reason: "bad-reply", thought, ...extra });
      }
    } catch {
      done({ ok: false, reason: "bad-reply" });
    }
  }
  return results;
}
