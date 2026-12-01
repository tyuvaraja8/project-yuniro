import { z } from "zod";

/** Per-brand ruleset (SPEC Appendix D). Every value is configurable; defaults come from Appendix B. */
export const BrandConfigSchema = z.object({
  brand: z.string().min(1),
  ownDomains: z.array(z.string()).default([]),
  utm: z
    .object({
      required: z.array(z.string()).default([]),
      campaignPattern: z.string().optional(),
      allowlist: z.array(z.string()).default([]),
    })
    .default({ required: [], allowlist: [] }),
  subject: z
    .object({ warnAt: z.number().int().positive(), blockAt: z.number().int().positive() })
    .refine((s) => s.blockAt > s.warnAt, { message: "blockAt must be above warnAt" })
    .default({ warnAt: 50, blockAt: 70 }),
  preheader: z.object({ warnAt: z.number().int().positive() }).default({ warnAt: 100 }),
  compliance: z.object({ addressRequired: z.boolean() }).default({ addressRequired: true }),
  tokenDefaults: z.record(z.string(), z.string()).default({}),
  tokenSampleValues: z.record(z.string(), z.string()).default({}),
});
export type BrandConfig = z.infer<typeof BrandConfigSchema>;

/** A neutral brand for tests and for runs with no brand chosen. */
export const defaultBrand: BrandConfig = BrandConfigSchema.parse({ brand: "default" });
