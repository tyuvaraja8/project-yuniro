import { z } from "zod";

/**
 * The offline switches (ADR-006, SPEC section 20). The shipped defaults make no network call:
 * link checking is off and state lives in memory only. Live link checking is network egress, so it
 * is refused unless the operator also acknowledges that URLs will be sent to the hosts named in
 * the email.
 */

const LinkCheckSchema = z
  .object({
    mode: z.enum(["off", "recorded", "live"]).default("off"),
    acknowledgeEgress: z.boolean().default(false),
  })
  .refine((c) => c.mode !== "live" || c.acknowledgeEgress, {
    message:
      'live link checking needs "acknowledgeEgress": true (it sends URLs to the hosts in the email)',
    path: ["acknowledgeEgress"],
  });

const StorageSchema = z
  .object({
    mode: z.enum(["memory", "file"]).default("memory"),
    /** Seconds an analysis is kept: positive, at most one day. */
    ttlSeconds: z.number().int().positive().max(86400).default(3600),
    dataDir: z.string().min(1).optional(),
  })
  .refine((s) => s.mode !== "file" || s.dataDir !== undefined, {
    message: "the file store needs a dataDir",
    path: ["dataDir"],
  });

export const AppConfigSchema = z.object({
  linkCheck: LinkCheckSchema.default({ mode: "off", acknowledgeEgress: false }),
  storage: StorageSchema.default({ mode: "memory", ttlSeconds: 3600 }),
});
export type AppConfig = z.infer<typeof AppConfigSchema>;
