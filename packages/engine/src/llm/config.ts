import { z } from "zod";
import { isPrivateOrInternalHost, parseHttpUrl } from "../checks/url.js";

/**
 * Provider configuration (ADR-006). The product has no online LLM: the only providers the schema
 * accepts are `stub` (recorded responses) and `local`, and `local` must point at this machine or
 * the owner's private network. Any hosted router or API (OpenRouter, the Anthropic API, ...) is
 * rejected when the configuration loads, so it cannot be enabled by editing a config file.
 */

const LocalSchema = z.object({
  baseUrl: z.string().refine(
    (u) => {
      const parsed = parseHttpUrl(u);
      return parsed !== null && parsed.userinfo === null && isPrivateOrInternalHost(parsed.host);
    },
    { message: "a local provider must be at a loopback or private network address" },
  ),
});

const HOSTED_HOST = "openrouter.ai";

const isLoopbackHost = (host: string): boolean =>
  host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);

/**
 * The demo-only hosted provider (ADR-006 amended 2026-12-02). Only the OpenRouter host over https is
 * allowed, or loopback so tests can use a local fake server. The egress acknowledgement
 * must be present and true, like live link checking.
 */
const MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._:-]*$/;

const HostedDemoSchema = z
  .object({
    baseUrl: z
      .string()
      .default(`https://${HOSTED_HOST}/api/v1`)
      .refine(
        (u) => {
          const parsed = parseHttpUrl(u);
          if (parsed === null || parsed.userinfo !== null) return false;
          const host = parsed.host.toLowerCase();
          // The key travels in a header, so it may only go to OpenRouter over https (no odd port), or to
          // this machine for a local fake server. A private-looking name could resolve publicly.
          if (isLoopbackHost(host)) return true;
          return parsed.scheme === "https" && host === HOSTED_HOST && parsed.port === null;
        },
        {
          message:
            "the demo provider may only use https://openrouter.ai or this machine (loopback)",
        },
      ),
    /** One model, the older way. Use `models` for a fallback order. */
    model: z.string().trim().regex(MODEL_ID, "a model id looks like provider/name").optional(),
    /** Models in the order to try them: when one fails, is throttled or is too slow, the next is asked. */
    models: z
      .array(z.string().trim().regex(MODEL_ID, "a model id looks like provider/name"))
      .min(1)
      .max(6)
      .optional(),
    acknowledgeEgress: z.literal(true, {
      message: "the demo provider needs acknowledgeEgress: true (synthetic samples only)",
    }),
    /** The whole advisory stage, across every model. */
    timeoutMs: z.number().int().min(1000).max(120000).default(30000),
    /** How long each model gets before the next one is asked. */
    modelTimeoutMs: z.number().int().min(2000).max(60000).default(10000),
    /**
     * What the model is asked to do. `rundown` (the default) sends only the findings, so the request is
     * tiny. `review` and `explain` send the whole sample and are much slower on free models.
     */
    tasks: z
      .array(z.enum(["rundown", "review", "explain"]))
      .min(1)
      .default(["rundown"]),
    /** Log a 400-character preview of each model reply (synthetic samples only), for debugging. */
    logReplies: z.boolean().default(false),
  })
  .superRefine((h, ctx) => {
    if ((h.model === undefined) === (h.models === undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["models"],
        message:
          "name the models to use: either `model` (one) or `models` (an ordered list), not both",
      });
    }
  })
  .transform((h) => ({
    baseUrl: h.baseUrl,
    acknowledgeEgress: h.acknowledgeEgress,
    timeoutMs: h.timeoutMs,
    modelTimeoutMs: h.modelTimeoutMs,
    logReplies: h.logReplies,
    tasks: [...new Set(h.tasks)],
    models: [...new Set(h.models ?? (h.model ? [h.model] : []))],
  }));

const ModelSchema = z.object({
  id: z.string().min(1),
  runsLocally: z.literal(true),
  vision: z.boolean().optional(),
  contextTokens: z.number().int().nonnegative().optional(),
});

export const ModelsConfigSchema = z
  .object({
    activeProvider: z.enum(["stub", "local", "hosted-demo"]).default("stub"),
    allowedProviders: z.array(z.enum(["stub", "local", "hosted-demo"])).default(["stub"]),
    local: LocalSchema.optional(),
    hostedDemo: HostedDemoSchema.optional(),
    models: z.array(ModelSchema).default([]),
  })
  .superRefine((c, ctx) => {
    if (!c.allowedProviders.includes(c.activeProvider)) {
      ctx.addIssue({
        code: "custom",
        path: ["activeProvider"],
        message: "the active provider is not on the allowed list",
      });
    }
    if (c.activeProvider === "local" && c.local === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["local"],
        message: "the local provider needs a baseUrl",
      });
    }
    if (c.activeProvider === "hosted-demo" && c.hostedDemo === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["hostedDemo"],
        message: "the demo provider needs a hostedDemo block with a model",
      });
    }
  });
export type ModelsConfig = z.infer<typeof ModelsConfigSchema>;
