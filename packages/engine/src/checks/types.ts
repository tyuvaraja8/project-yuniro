import type { BrandConfig } from "../config/brand.js";
import type { ParsedDocument } from "../parser/parse.js";
import type { PlatformProfile } from "../profiles/types.js";
import type { LinkResult, Severity, Span } from "../schema/index.js";

/** Everything a rule may read. Rules are pure functions of this; no clock, no randomness, no I/O. */
export interface CheckContext {
  doc: ParsedDocument;
  profile: PlatformProfile;
  brand: BrandConfig;
  /** Optional input: undefined means "not provided", which never creates a blocker. */
  subject?: string;
  preheader?: string;
  /** Live link results keyed by the trimmed URL (stubbed until M3). */
  links: ReadonlyMap<string, LinkResult>;
  /**
   * After fixes: for each link in the text being checked (keyed by its href value start), the URL
   * that link had in the ORIGINAL email, so a result survives a fix that only changed its query
   * string or whitespace.
   */
  originalLinkKeys?: ReadonlyMap<number, string>;
}

/** An exact edit proposed by a rule; the runner turns it into a Patch if it is safe. */
export interface FixDraft {
  start: number;
  end: number;
  replacement: string;
  reason: string;
  risk: "low" | "medium" | "high";
}

export interface Proposal {
  ruleId: string;
  severity: Severity;
  /** Offsets into the ORIGINAL html. Subject and preheader findings use {0,0} plus evidence.field. */
  span: Span;
  message: string;
  evidence?: Record<string, unknown>;
  fixes?: FixDraft[];
}

export interface Check {
  /** Short name used when a check fails ("check failed" info finding). */
  name: string;
  run(ctx: CheckContext): Proposal[];
}
