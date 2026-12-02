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
  model: string;
  timeoutMs: number;
}

export interface HostedDemoOptions {
  config: HostedDemoSettings;
  /** Read from the OPENROUTER_API_KEY environment variable by the caller; never from a file. */
  apiKey: string;
  gate: DemoGate;
  /** Tests pass a stand-in; the real one is the global fetch. */
  fetchImpl?: typeof fetch;
}

const MAX_REPLY_CHARS = 200_000;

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

  async function ask(messages: ChatMessage[], signal: AbortSignal): Promise<string> {
    let response: Response;
    try {
      response = await doFetch(url, {
        method: "POST",
        redirect: "error", // a reply may never send the key or the content somewhere else
        signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({ model: config.model, temperature: 0, messages }),
      });
    } catch {
      throw new Error("The demo model call failed (no connection).");
    }
    if (!response.ok) {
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

  /** The gate is checked on every call, first, so nothing is ever built for other content. */
  const guard = (request: AdvisoryRequest): void => gate.assert(request);

  return {
    name: "hosted-demo",

    async review(request, { signal }) {
      guard(request);
      const items = parseModelJson(await ask(buildReviewMessages(request), signal));
      if (items === undefined) throw new Error("The demo model reply was not understood.");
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
      const items = parseModelJson(await ask(buildExplainMessages(request), signal));
      if (items === undefined) throw new Error("The demo model reply was not understood.");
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
