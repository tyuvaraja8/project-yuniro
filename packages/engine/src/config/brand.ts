import { z } from "zod";
import { RULE_CATALOG } from "../checks/catalog.js";

/**
 * Per-brand ruleset (SPEC Appendix B and D). Every threshold the checks use is a setting here, with
 * the SPEC default, so a brand file changes behavior with no code change. Brand files written before
 * Phase 2 stay valid: every new setting has a default.
 */

/**
 * Rules a brand file may not switch off or lower: the unsubscribe link is a legal requirement
 * (CMP-001), and the https://www. link form is required for sends to work in SFMC (LINK-001/002).
 */
export const LOCKED_RULES: readonly string[] = ["CMP-001", "LINK-001", "LINK-002"];

const SEVERITY_RANK = { info: 0, warning: 1, blocker: 2 } as const;

const phrase = z.string().trim().min(1).max(80);
const phrases = z.array(phrase).max(100).default([]);

const AccessibilitySchema = z
  .object({
    /** Warn below this size for body text (SPEC default 14). */
    minFontPx: z.number().min(8).max(24).default(14),
    /** WCAG AA ratio for normal text (SPEC default 4.5). */
    contrastNormal: z.number().min(3).max(7).default(4.5),
    /** Ratio for large text: 18 pt, or 14 pt bold (SPEC default 3). */
    contrastLarge: z.number().min(2).max(4.5).default(3),
  })
  .default({ minFontPx: 14, contrastNormal: 4.5, contrastLarge: 3 });

const SizeSchema = z
  .object({
    /** Warn from this many KB of HTML (SPEC default 90). */
    warnKb: z.number().min(20).max(500).default(90),
    /** Gmail starts clipping here (SPEC default 102). */
    clipKb: z.number().min(20).max(500).default(102),
  })
  .refine((s) => s.clipKb > s.warnKb, { message: "clipKb must be above warnKb", path: ["clipKb"] })
  .default({ warnKb: 90, clipKb: 102 });

const SpamSchema = z
  .object({
    /** More phrases to flag (information only, like the built-in list). */
    extraPhrases: phrases,
    /** Built-in phrases this brand uses on purpose and does not want flagged. */
    allowedPhrases: phrases,
    /** An email with images and fewer visible words than this is "mostly images" (default 20). */
    imageOnlyWords: z.number().int().min(0).max(200).default(20),
    linkDensity: z
      .object({
        minLinks: z.number().int().min(1).max(500).default(10),
        ratio: z.number().gt(0).max(5).default(0.25),
      })
      .default({ minLinks: 10, ratio: 0.25 }),
  })
  .default({
    extraPhrases: [],
    allowedPhrases: [],
    imageOnlyWords: 20,
    linkDensity: { minLinks: 10, ratio: 0.25 },
  });

const RulesSchema = z
  .object({
    /** Rules switched off for this brand: no finding, no fix, left out of the counts. */
    disabled: z.array(z.string()).default([]),
    /** Rules whose severity is lowered for this brand. A severity is never raised. */
    downgrade: z.record(z.string(), z.enum(["warning", "info"])).default({}),
  })
  .superRefine((r, ctx) => {
    const known = (id: string): boolean => Object.hasOwn(RULE_CATALOG, id);
    r.disabled.forEach((id, i) => {
      if (!known(id)) {
        ctx.addIssue({ code: "custom", path: ["disabled", i], message: `${id} is not a rule` });
      } else if (LOCKED_RULES.includes(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["disabled", i],
          message: `${id} is a legal requirement and cannot be switched off`,
        });
      }
      if (id in r.downgrade) {
        ctx.addIssue({
          code: "custom",
          path: ["disabled", i],
          message: `${id} is both switched off and lowered; choose one`,
        });
      }
    });
    for (const [id, to] of Object.entries(r.downgrade)) {
      const info = known(id) ? RULE_CATALOG[id] : undefined;
      if (!info) {
        ctx.addIssue({ code: "custom", path: ["downgrade", id], message: `${id} is not a rule` });
      } else if (LOCKED_RULES.includes(id)) {
        ctx.addIssue({
          code: "custom",
          path: ["downgrade", id],
          message: `${id} is a legal requirement and cannot be lowered`,
        });
      } else if (SEVERITY_RANK[to] >= SEVERITY_RANK[info.severity]) {
        ctx.addIssue({
          code: "custom",
          path: ["downgrade", id],
          message: `${id} is already ${info.severity}; a rule can only be lowered, never raised`,
        });
      }
    }
  })
  .default({ disabled: [], downgrade: {} });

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
  compliance: z
    .object({
      addressRequired: z.boolean(),
      /** Text that counts as a physical address when it appears in the visible copy. */
      addressPhrases: phrases,
      /** The address to suggest when an email has none (one plain line). */
      postalAddress: z.string().trim().min(1).max(200).optional(),
    })
    .default({ addressRequired: true, addressPhrases: [] }),
  accessibility: AccessibilitySchema,
  size: SizeSchema,
  spam: SpamSchema,
  content: z.object({ extraLeftoverPhrases: phrases }).default({ extraLeftoverPhrases: [] }),
  rules: RulesSchema,
  tokenDefaults: z.record(z.string(), z.string()).default({}),
  tokenSampleValues: z.record(z.string(), z.string()).default({}),
});
export type BrandConfig = z.infer<typeof BrandConfigSchema>;

/** A neutral brand for tests and for runs with no brand chosen. */
export const defaultBrand: BrandConfig = BrandConfigSchema.parse({ brand: "default" });
