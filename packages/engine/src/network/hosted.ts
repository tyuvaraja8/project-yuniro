import type { AdvisoryProvider, AdvisoryRequest } from "../llm/advisory.js";
import {
  buildExplainMessages,
  buildReviewMessages,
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

/** One try of one model: which, whether it gave a usable answer, and the HTTP status if it refused. */
export interface HostedAttempt {
  model: string;
  ok: boolean;
  status?: number;
}

export interface HostedDemoOptions {
  config: HostedDemoSettings;
  /** Read from the OPENROUTER_API_KEY environment variable by the caller; never from a file. */
  apiKey: string;
  gate: DemoGate;
  /** Tests pass a stand-in; the real one is the global fetch. */
  fetchImpl?: typeof fetch;
  /** Told after each try (model name, outcome, status). Never receives content or the key. */
  onAttempt?: (attempt: HostedAttempt) => void;
}

const MAX_REPLY_CHARS = 200_000;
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
        body: JSON.stringify({ model, temperature: 0, messages }),
      });
    } catch {
      throw new Error("The demo model call failed (no connection).");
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
      throw Object.assign(new Error(`The demo model call failed (status ${response.status}).`), {
        status: response.status,
      });
    }
    const text = await response.text();
    if (text.length > MAX_REPLY_CHARS) throw new Error("The demo model reply was too large.");
    let content: unknown;
    try {
      const body = JSON.parse(text) as {
        choices?: Array<{ message?: { content?: unknown } }>;
      };
      content = body.choices?.[0]?.message?.content;
    } catch {
      throw new Error("The demo model reply was not understood.");
    }
    if (typeof content !== "string") throw new Error("The demo model reply was not understood.");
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
        if (items === undefined) throw new Error("The demo model reply was not understood.");
        options.onAttempt?.({ model, ok: true });
        return items;
      } catch (err) {
        const status = (err as { status?: unknown } | null)?.status;
        options.onAttempt?.({
          model,
          ok: false,
          ...(typeof status === "number" ? { status } : {}),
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
