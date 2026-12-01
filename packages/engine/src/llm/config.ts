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

const ModelSchema = z.object({
  id: z.string().min(1),
  runsLocally: z.literal(true),
  vision: z.boolean().optional(),
  contextTokens: z.number().int().nonnegative().optional(),
});

export const ModelsConfigSchema = z
  .object({
    activeProvider: z.enum(["stub", "local"]).default("stub"),
    allowedProviders: z.array(z.enum(["stub", "local"])).default(["stub"]),
    local: LocalSchema.optional(),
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
  });
export type ModelsConfig = z.infer<typeof ModelsConfigSchema>;
