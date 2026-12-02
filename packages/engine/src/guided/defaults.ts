import type { BrandConfig } from "../config/brand.js";
import { decodeEntities } from "../checks/linkinfo.js";
import { isApexHost } from "../checks/url.js";
import type { ParsedDocument } from "../parser/parse.js";
import type { PatchState } from "../patch/engine.js";
import type { PlatformProfile } from "../profiles/types.js";
import type { Finding, Patch } from "../schema/index.js";
import { buildGuidedPatch, guidedKindOf } from "./guided.js";

/**
 * Suggested values for the findings a person would otherwise have to type a value for. Everything here
 * is deterministic and conservative: a suggestion exists only where one can be worked out from the
 * email itself or from the brand's own settings, and it is still shown as a previewed edit the person
 * accepts. Where only a person knows (a broken link's real destination, replacement wording) there is
 * no suggestion and the finding is left for them.
 *
 * Pure: no clock, no network, no randomness.
 */

export interface SuggestContext {
  brand: BrandConfig;
  profile: PlatformProfile;
  /** The subject line, when one was given (needed to shorten it). */
  subject?: string;
}

const within = (outer: { start: number; end: number }, span: { start: number; end: number }) =>
  outer.start <= span.start && span.end <= outer.end;

const cap = (s: string): string => (s === "" ? s : s.charAt(0).toUpperCase() + s.slice(1));

/** Words from a file or page name: letters only, no camera prefixes or bare numbers. */
const NOISE = new Set([
  "img",
  "dsc",
  "image",
  "photo",
  "picture",
  "pic",
  "screenshot",
  "untitled",
  "copy",
]);
function wordsOf(name: string): string[] {
  let decoded = name;
  try {
    decoded = decodeURIComponent(name);
  } catch {
    /* keep the raw name */
  }
  return decoded
    .replace(/\.[A-Za-z0-9]{2,5}$/, "")
    .split(/[-_.\s+]+/)
    .filter((w) => /^[A-Za-z]{2,}$/.test(w) && !NOISE.has(w.toLowerCase()))
    .map((w) => w.toLowerCase());
}

const lastSegment = (path: string): string => {
  const parts =
    path
      .split(/[?#]/)[0]
      ?.split("/")
      .filter((p) => p !== "") ?? [];
  return parts[parts.length - 1] ?? "";
};

const BUILTIN_FALLBACKS: ReadonlyArray<[RegExp, string]> = [
  [/^(first[_ ]?name|fname|given[_ ]?name|subscriber[_ ]?first[_ ]?name)$/i, "there"],
];

function linkOf(doc: ParsedDocument, f: Finding) {
  return doc.links.find((l) => within(l.href, f.span));
}

function stagingToWww(
  doc: ParsedDocument,
  f: Finding,
  profile: PlatformProfile,
): string | undefined {
  const raw = linkOf(doc, f)?.href.value;
  if (raw == null) return undefined;
  const m = /^(?:https?:)\/\/([^/?#]+)(.*)$/i.exec(decodeEntities(raw.trim()));
  if (!m) return undefined;
  const labels = (m[1] as string).split(":")[0]!.toLowerCase().split(".");
  if (labels.length < 3 || !profile.stagingLabels.includes(labels[0] as string)) return undefined;
  const rest = labels.slice(1).join(".");
  // drop the staging label; a bare domain gets www in front, a deeper name keeps the name it had
  return `https://${isApexHost(rest) ? "www." : ""}${rest}${m[2] ?? ""}`;
}

/** Links whose job is not "go to the shop": a home page would look like a fix and be wrong. */
const UTILITY_LINK =
  /unsubscribe|opt[- ]?out|preference|manage|view\b.*\b(browser|online|email|web)|forward|privacy|terms|contact|help|support/i;

function homePageOf(doc: ParsedDocument, f: Finding, brand: BrandConfig): string | undefined {
  const link = doc.links.find((l) => within(l.href, f.span));
  if (link && UTILITY_LINK.test(link.text)) return undefined;
  const own = brand.ownDomains[0]?.trim().toLowerCase();
  if (!own || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(own)) return undefined;
  return isApexHost(own) ? `https://www.${own}/` : `https://${own}/`;
}

function altFromImage(doc: ParsedDocument, f: Finding): string | undefined {
  const img = doc.images.find((i) => within(i.tag, f.span));
  const src = img?.src?.value;
  if (!src) return undefined;
  const words = wordsOf(lastSegment(src));
  // a name made only of hex-looking pieces (deadbeef, 0a1b2c) describes nothing
  const meaningful = words.some((w) => w.length >= 3 && !/^[a-f]+$/.test(w));
  return words.length === 0 || !meaningful ? undefined : cap(words.join(" "));
}

function linkTextFromAddress(doc: ParsedDocument, f: Finding): string | undefined {
  const link = doc.links.find((l) => l.start === f.span.start && l.end === f.span.end);
  const raw = link?.href.value;
  if (raw == null) return undefined;
  const m = /^https?:\/\/([^/?#]+)(.*)$/i.exec(decodeEntities(raw.trim()));
  if (!m) return undefined;
  const words = wordsOf(lastSegment(m[2] ?? ""));
  if (words.length > 0) return `View ${words.join(" ")}`.slice(0, 80);
  const host = (m[1] as string)
    .split(":")[0]!
    .toLowerCase()
    .replace(/^www\./, "");
  return /^[a-z0-9.-]+$/.test(host) ? `Visit ${host}` : undefined;
}

function tokenFallback(doc: ParsedDocument, f: Finding, brand: BrandConfig): string | undefined {
  const token = doc.regions.find(
    (r) => r.kind === "token" && r.start === f.span.start && r.end === f.span.end,
  );
  const name = token?.name;
  if (!name) return undefined;
  const own = Object.entries(brand.tokenDefaults).find(
    ([k]) => k.toLowerCase() === name.toLowerCase(),
  );
  if (own) return own[1];
  return BUILTIN_FALLBACKS.find(([re]) => re.test(name))?.[1];
}

function shorterSubject(subject: string | undefined, limit: number): string | undefined {
  if (subject === undefined || subject.length <= limit) return undefined;
  let out = "";
  for (const word of subject.trim().split(/\s+/)) {
    const next = out === "" ? word : `${out} ${word}`;
    if (next.length > limit) break;
    out = next;
  }
  out = out.replace(/[\s,;:\-–—]+$/, "");
  return out === "" ? undefined : out;
}

/** A suggested value for this finding, or undefined when only a person can say. */
export function suggestValue(
  doc: ParsedDocument,
  finding: Finding,
  ctx: SuggestContext,
): string | undefined {
  if (finding.source !== "rule" || guidedKindOf(finding) === undefined) return undefined;
  switch (finding.ruleId) {
    case "LINK-005":
      return stagingToWww(doc, finding, ctx.profile);
    case "LINK-003":
      return homePageOf(doc, finding, ctx.brand);
    case "IMG-001":
    case "IMG-002":
      return altFromImage(doc, finding);
    case "TOK-001":
      return tokenFallback(doc, finding, ctx.brand);
    case "A11Y-005":
      return String(ctx.brand.accessibility.minFontPx);
    case "A11Y-002":
      return linkTextFromAddress(doc, finding);
    case "SUBJ-001":
    case "SUBJ-002":
      return shorterSubject(ctx.subject, ctx.brand.subject.warnAt);
    default:
      return undefined;
  }
}

export interface AutoFixes {
  /** Proposed (not applied) edits, one per finding, none overlapping. */
  patches: Patch[];
  /** Findings left for a person, with the reason in plain words. */
  skipped: Array<{ findingId: string; ruleId: string; reason: string }>;
}

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }): boolean =>
  a.start === a.end && b.start === b.end ? a.start === b.start : a.start < b.end && b.start < a.end;

/**
 * One proposed edit for every open rule finding that has a suggested value. The edits are built the
 * same way as a typed value (so they pass the same checks), marked as suggestions to look over, and
 * never overlap each other. The subject is not HTML and is left to its own form.
 */
export function buildAutoFixes(
  doc: ParsedDocument,
  findings: readonly Finding[],
  ctx: SuggestContext,
  state?: PatchState,
): AutoFixes {
  const patches: Patch[] = [];
  const skipped: AutoFixes["skipped"] = [];
  const skip = (f: Finding, reason: string): void =>
    void skipped.push({ findingId: f.id, ruleId: f.ruleId, reason });

  for (const f of findings) {
    if (f.status !== "open" || f.source !== "rule") continue;
    const kind = guidedKindOf(f);
    if (kind === undefined) continue; // nothing a typed value could fix; not this button's job
    if (kind === "subject") {
      skip(f, "The subject line is changed with its own form.");
      continue;
    }
    if (kind === "text") {
      skip(f, "Only a person can write the replacement wording.");
      continue;
    }
    const value = suggestValue(doc, f, ctx);
    if (value === undefined) {
      skip(f, "There is no safe default for this one: a person has to type the value.");
      continue;
    }
    const built = buildGuidedPatch(doc, f, value, state);
    if (!built.ok) {
      skip(f, built.message);
      continue;
    }
    if (patches.some((p) => overlaps(p, built.patch))) {
      skip(f, "This overlaps another suggested fix. Apply that one first and run the check again.");
      continue;
    }
    patches.push({
      ...built.patch,
      risk: "medium",
      reason: `Suggested: ${built.patch.reason} (${value}) Check it before applying.`,
    });
  }
  return { patches, skipped };
}
