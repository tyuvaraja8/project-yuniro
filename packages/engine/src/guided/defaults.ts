import { ampscriptFallbackAt } from "../checks/tokens.js";
import { defaultFor } from "../config/sample-record.js";
import type { BrandConfig } from "../config/brand.js";
import { contrastRatio, parseColor } from "../checks/color.js";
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
  const region = doc.regions.find(
    (r) =>
      (r.kind === "token" || r.kind === "inlineAmp") &&
      r.start === f.span.start &&
      r.end === f.span.end,
  );
  if (!region) return undefined;
  const name =
    region.kind === "token"
      ? region.name
      : ampscriptFallbackAt(doc, region.start, doc.html.slice(region.start + 3, region.end - 3))
          ?.key;
  return name ? defaultFor(brand, name) : undefined;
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

/** Dark text for a light background, light text for a dark one: the first candidate that is readable. */
function readableColor(finding: Finding): string | undefined {
  const bg =
    typeof finding.evidence?.background === "string"
      ? parseColor(finding.evidence.background)
      : null;
  const required = typeof finding.evidence?.required === "number" ? finding.evidence.required : 4.5;
  if (!bg || bg.a !== 1) return undefined;
  const light = bg.r * 0.299 + bg.g * 0.587 + bg.b * 0.114 > 140;
  for (const candidate of light ? ["#222222", "#000000"] : ["#ffffff", "#f5f5f5"]) {
    const rgb = parseColor(candidate);
    if (rgb && contrastRatio(rgb, bg) >= required) return candidate;
  }
  return undefined;
}

/** The level that keeps the outline in order: one below the heading above it. */
function nextHeadingLevel(doc: ParsedDocument, finding: Finding): string | undefined {
  const at = doc.headings.findIndex((h) => h.tag.start === finding.span.start);
  const prev = at > 0 ? (doc.headings[at - 1] as { level: number }).level : undefined;
  return prev === undefined || prev >= 6 ? undefined : String(prev + 1);
}

/** The platform's own unsubscribe string, when it has one (SFMC: %%unsub_center_url%%). */
function unsubscribeString(profile: PlatformProfile): string | undefined {
  const name = profile.systemStrings.find((s) => s.includes("unsub"));
  return name ? `%%${name}%%` : undefined;
}

const sentenceCase = (s: string): string => {
  const lower = s.toLowerCase();
  const first = Array.from(lower).findIndex((c) => /\p{L}/u.test(c));
  if (first < 0) return lower;
  const chars = Array.from(lower);
  chars[first] = (chars[first] as string).toUpperCase();
  return chars.join("");
};

/**
 * A suggested replacement for the subject or preheader, worked out from the text alone (it never needs
 * the HTML). Only where one is safe: shorter at a word boundary, calmer capitals, one mark of
 * punctuation. A personalization token or a repeated subject needs a person.
 */
export function suggestField(
  finding: Finding,
  input: { subject?: string; preheader?: string },
  brand: BrandConfig,
): string | undefined {
  const kind = guidedKindOf(finding);
  const evidence = finding.evidence ?? {};
  let out: string | undefined;
  if (kind === "subject" && input.subject) {
    if (finding.ruleId === "SUBJ-001" || finding.ruleId === "SUBJ-002") {
      out = shorterSubject(input.subject, brand.subject.warnAt);
    } else if (finding.ruleId === "SUBJ-003") {
      if (evidence.kind === "all-caps") out = sentenceCase(input.subject);
      else if (evidence.kind === "repeated-punctuation") {
        out = input.subject.replace(/([!?])[!?]+/g, "$1");
      }
    }
  } else if (kind === "preheader" && input.preheader && finding.ruleId === "PRE-001") {
    if (evidence.reason === "too-long")
      out = shorterSubject(input.preheader, brand.preheader.warnAt);
  }
  return out !== undefined &&
    out.trim() !== "" &&
    out !== (kind === "subject" ? input.subject : input.preheader)
    ? out
    : undefined;
}

/**
 * The date phrase with its weekday corrected ("Friday, March 14, 2025" that is really a Friday keeps
 * its day; a wrong one gets the day the calendar says). Only the leading weekday word changes, in the
 * same short or long form the email used. The date itself is never touched: the engine can not know
 * which of the two was meant, so the fix is previewed and is a suggestion, not a certainty.
 */
function correctedWeekday(finding: Finding): string | undefined {
  const text = finding.evidence?.text;
  const expected = finding.evidence?.expected;
  if (typeof text !== "string" || typeof expected !== "string") return undefined;
  const m = /^([A-Za-z]+)/.exec(text);
  if (!m) return undefined;
  const word = m[1] as string;
  const short = word.length <= 5; // every full weekday name is longer than that
  return (short ? expected.slice(0, 3) : expected) + text.slice(word.length);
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
      return guidedKindOf(finding) === "color"
        ? readableColor(finding)
        : String(ctx.brand.accessibility.minFontPx);
    case "A11Y-003":
      return nextHeadingLevel(doc, finding);
    case "CMP-002":
      return ctx.brand.compliance.postalAddress;
    case "CMP-001":
      return unsubscribeString(ctx.profile);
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
    if (kind === "subject" || kind === "preheader") {
      skip(f, `The ${kind} is changed with its own form.`);
      continue;
    }
    if (kind === "text" && f.ruleId !== "CONS-002") {
      skip(f, "Only a person can write the replacement wording.");
      continue;
    }
    const value = f.ruleId === "CONS-002" ? correctedWeekday(f) : suggestValue(doc, f, ctx);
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
