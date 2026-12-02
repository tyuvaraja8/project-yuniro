import type { Category, Severity } from "../schema/index.js";

export interface RuleInfo {
  category: Category;
  /** Default severity (SPEC section 8); a rule may lower it with a reason, never raise it. */
  severity: Severity;
  title: string;
}

const r = (category: Category, severity: Severity, title: string): RuleInfo => ({
  category,
  severity,
  title,
});

/** Every deterministic rule id in SPEC section 8, with its category and default severity. */
export const RULE_CATALOG: Readonly<Record<string, RuleInfo>> = {
  "LINK-001": r("link", "blocker", "Link is missing www and does not land on a live page"),
  "LINK-002": r("link", "warning", "Link is missing www but lands on a live page"),
  "LINK-003": r("link", "blocker", "Empty or placeholder link"),
  "LINK-004": r("link", "warning", "Link uses http instead of https"),
  "LINK-005": r("link", "blocker", "Link points to a local, staging or internal host"),
  "LINK-006": r("link", "warning", "Stray whitespace in link"),
  "LINK-007": r("link", "warning", "Suspicious link"),
  "LINK-008": r("link", "warning", "Link text shows a different domain than the link goes to"),
  "LINK-009": r("link", "blocker", "Broken link"),
  "LINK-010": r("link", "warning", "Redirect chain too long, domain change or https downgrade"),
  "LINK-011": r("link", "warning", "Landing page looks like a not-found page"),
  "LINK-012": r("link", "info", "Link could not be verified"),
  "UTM-001": r("utm", "warning", "Required UTM parameter missing"),
  "UTM-002": r("utm", "warning", "UTM values differ between links"),
  "UTM-003": r("utm", "info", "UTM casing differs from convention"),
  "TOK-001": r("token", "blocker", "Personalization without a fallback"),
  "TOK-002": r("token", "blocker", "Malformed or unclosed personalization or AMPscript"),
  "SUBJ-001": r("subject", "warning", "Subject is long"),
  "SUBJ-002": r("subject", "blocker", "Subject is too long"),
  "SUBJ-003": r("subject", "warning", "Subject style"),
  "PRE-001": r("preheader", "warning", "Preheader problem"),
  "IMG-001": r("image", "blocker", "Image has no alt text"),
  "IMG-002": r("image", "warning", "Alt text looks like a filename"),
  "CMP-001": r("compliance", "blocker", "No unsubscribe link"),
  "CMP-002": r("compliance", "warning", "No physical address"),
  "CONS-001": r("content", "warning", "Offer differs between subject, preheader and body"),
  "CONS-002": r("content", "warning", "A weekday does not match its date"),
  "TXT-001": r("content", "warning", "Leftover placeholder text"),
  "A11Y-001": r("accessibility", "warning", "Missing page language"),
  "A11Y-002": r("accessibility", "warning", "Vague link text"),
  "A11Y-003": r("accessibility", "warning", "Heading levels skipped"),
  "A11Y-004": r("accessibility", "warning", "Layout table missing role"),
  "A11Y-005": r("accessibility", "warning", "Low contrast or small text"),
  "SPAM-001": r("spam", "info", "Spam-risk signals"),
  "SPAM-002": r("spam", "warning", "Email is close to Gmail's clipping size"),
};

export const RULE_IDS: readonly string[] = Object.keys(RULE_CATALOG);
