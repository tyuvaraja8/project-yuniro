import { z } from "zod";

/** Maximum pasted HTML size in bytes (SPEC FR-01, Appendix B). */
export const MAX_HTML_BYTES = 2 * 1024 * 1024;

export const SeveritySchema = z.enum(["blocker", "warning", "info"]);
export const SourceSchema = z.enum(["rule", "llm"]);
export const ConfidenceSchema = z.enum(["high", "medium", "low"]);
export const CategorySchema = z.enum([
  "link",
  "utm",
  "token",
  "subject",
  "preheader",
  "image",
  "compliance",
  "content",
  "accessibility",
  "spam",
]);
export const StageNameSchema = z.enum(["parse", "static", "links", "llm", "verdict"]);

export type Severity = z.infer<typeof SeveritySchema>;
export type Source = z.infer<typeof SourceSchema>;
export type Confidence = z.infer<typeof ConfidenceSchema>;
export type Category = z.infer<typeof CategorySchema>;
export type StageName = z.infer<typeof StageNameSchema>;

/** Character offsets into the ORIGINAL html; end is exclusive. */
export const SpanSchema = z
  .object({
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
  })
  .refine((s) => s.end >= s.start, { message: "span end must not be before start" });
export type Span = z.infer<typeof SpanSchema>;

export const FindingSchema = z
  .object({
    id: z.string().min(1),
    ruleId: z.string().min(1),
    category: CategorySchema,
    severity: SeveritySchema,
    source: SourceSchema,
    confidence: ConfidenceSchema.optional(),
    span: SpanSchema,
    message: z.string().min(1),
    evidence: z.record(z.string(), z.unknown()).optional(),
    patchIds: z.array(z.string()),
    status: z.enum(["open", "resolved", "overridden"]),
  })
  .superRefine((f, ctx) => {
    if (f.source === "llm" && f.confidence === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["confidence"],
        message: "llm findings need confidence",
      });
    }
    if (f.source === "rule" && f.confidence !== undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["confidence"],
        message: "rule findings carry no confidence",
      });
    }
    if (f.source === "llm" && f.severity === "blocker") {
      ctx.addIssue({
        code: "custom",
        path: ["severity"],
        message: "llm findings are capped at warning",
      });
    }
  });
export type Finding = z.infer<typeof FindingSchema>;

export const PatchStatusSchema = z.enum(["proposed", "applied", "dismissed", "stale"]);
export type PatchStatus = z.infer<typeof PatchStatusSchema>;

/**
 * An exact text edit against the ORIGINAL html. `expected` is the original text at
 * [start, end) when the patch was proposed; it lets the engine detect drift.
 */
export const PatchSchema = z
  .object({
    id: z.string().min(1),
    findingId: z.string().min(1),
    start: z.number().int().nonnegative(),
    end: z.number().int().nonnegative(),
    expected: z.string(),
    replacement: z.string(),
    reason: z.string().min(1),
    risk: z.enum(["low", "medium", "high"]),
    origin: SourceSchema,
    state: PatchStatusSchema,
    note: z.string().optional(),
    /**
     * The one platform system string (for example unsub_center_url) this patch is allowed to bring in.
     * Any other protected syntax in the replacement is still refused.
     */
    allowsSystemString: z
      .string()
      .regex(/^[a-z0-9_]{1,64}$/)
      .optional(),
  })
  .refine((p) => p.end >= p.start, { message: "patch end must not be before start" });
export type Patch = z.infer<typeof PatchSchema>;

export const OverrideSchema = z.object({
  findingId: z.string().min(1),
  note: z.string().trim().min(1),
  at: z.string(),
});
export type Override = z.infer<typeof OverrideSchema>;

export const LinkResultSchema = z.object({
  url: z.string(),
  resolvedUrl: z.string().optional(),
  state: z.enum(["ok", "ok-redirect", "broken", "unverified"]),
  status: z.number().int().optional(),
  chain: z.array(z.string()),
  domainChanged: z.boolean(),
  httpsDowngrade: z.boolean(),
  landing: z
    .object({
      title: z.string().optional(),
      h1: z.string().optional(),
      excerpt: z.string().optional(),
      soft404: z.boolean(),
    })
    .optional(),
  unverifiedReason: z
    .enum(["bot-protection", "timeout", "tokenized", "no-connection", "blocked"])
    .optional(),
  /** Apex links only: does the www host resolve? Gates the www fix (SPEC section 9). */
  wwwHostResolves: z.boolean().optional(),
});
export type LinkResult = z.infer<typeof LinkResultSchema>;

/** One URL the link checker is asked to check (SPEC section 9). `checkWww` asks for the www probe. */
export const LinkCheckRequestSchema = z.object({
  url: z.string().regex(/^https?:\/\//i, "only http and https links are checked"),
  checkWww: z.boolean().default(false),
});
export type LinkCheckRequest = z.infer<typeof LinkCheckRequestSchema>;

export const StageStateSchema = z.object({
  state: z.enum(["pending", "running", "done", "skipped", "failed"]),
  progress: z.object({ done: z.number().int(), total: z.number().int() }).optional(),
  ms: z.number().optional(),
});
export type StageState = z.infer<typeof StageStateSchema>;

export const VerdictSchema = z.object({
  result: z.enum(["go", "no-go"]),
  openBlockers: z.array(z.string()),
  byCategory: z.partialRecord(
    CategorySchema,
    z.object({
      pass: z.number().int().nonnegative(),
      warn: z.number().int().nonnegative(),
      fail: z.number().int().nonnegative(),
    }),
  ),
});
export type Verdict = z.infer<typeof VerdictSchema>;

const utf8Length = (s: string): number => new TextEncoder().encode(s).length;

export const HtmlInputSchema = z
  .string()
  .min(1, "Paste the email HTML to check.")
  .refine((s) => utf8Length(s) <= MAX_HTML_BYTES, { message: "HTML is larger than 2 MB" });

/** A brand file's id: its file name without .json. */
export const BrandIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/, "a brand id is a plain file name");

export const ProfileInfoSchema = z.object({ id: z.string().min(1), isDefault: z.boolean() });
export type ProfileInfo = z.infer<typeof ProfileInfoSchema>;

export const BrandInfoSchema = z.object({ id: BrandIdSchema, isDefault: z.boolean() });
export type BrandInfo = z.infer<typeof BrandInfoSchema>;

export const AnalysisInputSchema = z.object({
  html: HtmlInputSchema,
  /** Which brand ruleset the checks used. */
  brand: BrandIdSchema.optional(),
  subject: z.string().optional(),
  preheader: z.string().optional(),
  profile: z.string().min(1).max(32),
  llmEnabled: z.boolean(),
});
export type AnalysisInput = z.infer<typeof AnalysisInputSchema>;

/** The plain-English summary at the top of a report (a fixed template, no model). */
export const SummarySchema = z.object({
  headline: z.string(),
  points: z.array(z.string()),
  /** Fixed "before you send" reminders about what this tool cannot see (never affect the verdict). */
  notes: z.array(z.string()).default([]),
});
export type Summary = z.infer<typeof SummarySchema>;

/** A plain-English explanation of one AMPscript block or call, written by a model (advisory only). */
export const ExplanationSchema = z.object({
  id: z.string().min(1),
  span: SpanSchema,
  text: z.string().min(1).max(600),
  source: z.literal("llm"),
});
export type Explanation = z.infer<typeof ExplanationSchema>;

/** A finding that can be fixed by typing a value (an address, an image description). */
export const GuidedOfferSchema = z.object({
  findingId: z.string().min(1),
  ruleId: z.string().min(1),
  kind: z.enum([
    "url",
    "alt",
    "subject",
    "preheader",
    "fallback",
    "text",
    "linktext",
    "size",
    "color",
    "heading",
    "address",
    "unsubscribe",
  ]),
  label: z.string(),
  hint: z.string(),
  /** A suggested value for the subject or preheader form (worked out without reading the HTML). */
  suggested: z.string().optional(),
  /** Id of a proposed (not applied) fix for this finding, when one exists (typed or suggested). */
  proposed: z.string().optional(),
});
export type GuidedOfferShape = z.infer<typeof GuidedOfferSchema>;

/** A change a person made to an input that is not HTML (the subject line), kept so it can be shown. */
export const InputChangeSchema = z.object({
  field: z.enum(["subject", "preheader"]),
  before: z.string().nullable(),
  after: z.string(),
  at: z.string(),
});
export type InputChange = z.infer<typeof InputChangeSchema>;

/** A short plain-English rundown of the findings, written by a model (advisory only). */
export const RundownSchema = z.object({
  text: z.string().min(1).max(700),
  source: z.literal("llm"),
});
export type Rundown = z.infer<typeof RundownSchema>;

/** One open blocker's place in the ranked list, with the reason in plain English. */
export const RankingEntrySchema = z.object({
  findingId: z.string().min(1),
  rank: z.number().int().positive(),
  reason: z.string(),
});
export type RankingEntry = z.infer<typeof RankingEntrySchema>;

export const AnalysisSchema = z.object({
  id: z.string().min(1),
  createdAt: z.string(),
  input: AnalysisInputSchema,
  stages: z.record(StageNameSchema, StageStateSchema),
  findings: z.array(FindingSchema),
  links: z.array(LinkResultSchema),
  patches: z.array(PatchSchema),
  overrides: z.array(OverrideSchema),
  verdict: VerdictSchema,
  /** Open blockers in ranked order (the same order as `verdict.openBlockers`). */
  ranking: z.array(RankingEntrySchema).default([]),
  /** Plain-English summary built from the deterministic findings. */
  summary: SummarySchema.default({ headline: "", points: [], notes: [] }),
  /** AI rundown of the findings (demo mode only). Cleared when a person changes anything. */
  rundown: RundownSchema.optional(),
  /** AI explanations of AMPscript (demo mode only; empty otherwise). They never affect the verdict. */
  explanations: z.array(ExplanationSchema).default([]),
  /** Findings that can be fixed by typing a value; the screens show a form for each. */
  guided: z.array(GuidedOfferSchema).default([]),
  /** Changes to inputs that are not HTML (the subject), oldest first. Applied changes are final. */
  inputChanges: z.array(InputChangeSchema).default([]),
  /** Ids of applied patches, in the order they were applied. */
  appliedOrder: z.array(z.string()).default([]),
  currentHtml: z.string(),
});
export type Analysis = z.infer<typeof AnalysisSchema>;

// ---- API payloads (SPEC section 6) ----

export const CreateAnalysisRequestSchema = z.object({
  html: HtmlInputSchema,
  /** A brand id from GET /api/brands; the server's default brand when left out. */
  brand: BrandIdSchema.optional(),
  subject: z.string().optional(),
  preheader: z.string().optional(),
  /** A profile id from GET /api/profiles; sfmc when left out. */
  profile: z
    .string()
    .regex(/^[a-z][a-z0-9-]{0,31}$/, "a profile id is a short lowercase name")
    .default("sfmc"),
  llm: z.boolean().default(false),
});
export type CreateAnalysisRequest = z.infer<typeof CreateAnalysisRequestSchema>;

export const OverrideRequestSchema = z.object({ note: z.string().trim().min(1) });
export const ApplyPatchesRequestSchema = z.object({ patchIds: z.array(z.string().min(1)).min(1) });

export const ApiErrorSchema = z.object({
  error: z.enum(["invalid_input", "not_found", "patch_conflict", "too_large", "forbidden"]),
  fields: z.array(z.string()).optional(),
  /** A plain-English reason, set when a typed value was refused. */
  message: z.string().optional(),
  conflictsWith: z.array(z.string()).optional(),
  /** Patches that could not be applied, with the reason (409). */
  rejected: z.array(z.object({ patchId: z.string(), reason: z.string() })).optional(),
  limitBytes: z.number().optional(),
});
export type ApiError = z.infer<typeof ApiErrorSchema>;

// ---- Streaming events ----

export const StreamEventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("stage"),
    data: StageStateSchema.extend({ name: StageNameSchema }),
  }),
  z.object({ type: z.literal("findings"), data: z.object({ findings: z.array(FindingSchema) }) }),
  z.object({ type: z.literal("rundown"), data: z.object({ text: z.string() }) }),
  z.object({
    type: z.literal("explanations"),
    data: z.object({ explanations: z.array(ExplanationSchema) }),
  }),
  z.object({ type: z.literal("link"), data: LinkResultSchema }),
  z.object({ type: z.literal("verdict"), data: VerdictSchema }),
  z.object({ type: z.literal("complete"), data: z.object({ elapsedMs: z.number() }) }),
]);
export type StreamEvent = z.infer<typeof StreamEventSchema>;
