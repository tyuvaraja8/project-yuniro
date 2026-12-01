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
const HostedDemoSchema = z.object({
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
        message: "the demo provider may only use https://openrouter.ai or this machine (loopback)",
      },
    ),
  model: z.string().trim().min(1),
  acknowledgeEgress: z.literal(true, {
    message: "the demo provider needs acknowledgeEgress: true (synthetic samples only)",
  }),
  timeoutMs: z.number().int().min(1000).max(120000).default(30000),
});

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
