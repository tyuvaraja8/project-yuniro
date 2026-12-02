import { stableId } from "../checks/helpers.js";
import { isApexHost, isPrivateOrInternalHost, parseHttpUrl } from "../checks/url.js";
import type { ParsedDocument } from "../parser/parse.js";
import type { Finding, GuidedOfferShape, Patch } from "../schema/index.js";

/**
 * Guided fixes (Phase 2, owner decision Q1/Q9). Some findings have no automatic fix because only a
 * person knows the right value: where an empty or staging link should go, what an image shows. The
 * person types the value and this module turns it into an ordinary proposed patch, an exact
 * `(start, end, replacement)` edit of the ORIGINAL text. From there it goes through the same preview,
 * conflict and protected-region checks as every other fix, and once applied it is final.
 *
 * Pure: nothing here reads the clock, the network or the file system.
 */

export type GuidedKind = "url" | "alt" | "subject";

/** The rules that can be fixed with a typed value, and what kind of value each takes. */
export const GUIDED_RULES: Readonly<Record<string, GuidedKind>> = {
  "LINK-003": "url",
  "LINK-005": "url",
  "IMG-001": "alt",
  "IMG-002": "alt",
  "SUBJ-001": "subject",
  "SUBJ-002": "subject",
};

export type GuidedOffer = GuidedOfferShape;

const COPY: Record<GuidedKind, { label: string; hint: string }> = {
  url: {
    label: "Web address for this link",
    hint: "Starts with https:// and uses the www form, for example https://www.example.com/sale",
  },
  alt: {
    label: "Describe what the image shows",
    hint: "A short phrase a screen reader can read, up to 125 characters",
  },
  subject: {
    label: "New subject line",
    hint: "Shorter subjects get read: about 50 characters is a good target",
  },
};

/** The open findings that can be fixed by typing a value. */
export function guidedOffers(findings: readonly Finding[]): GuidedOffer[] {
  const offers: GuidedOffer[] = [];
  for (const f of findings) {
    const kind = GUIDED_RULES[f.ruleId];
    if (kind === undefined || f.status !== "open" || f.source !== "rule") continue;
    offers.push({ findingId: f.id, ruleId: f.ruleId, kind, ...COPY[kind] });
  }
  return offers;
}

export type GuidedResult = { ok: true; patch: Patch } | { ok: false; message: string };

const refuse = (message: string): GuidedResult => ({ ok: false, message });

/** Characters that could break out of a quoted attribute or hide something from a reader. */
const UNSAFE = /["'<>`]/;

/** Invisible and direction-changing characters (zero width space, bidi override, ...) mislead readers. */
const INVISIBLE = /\p{Cf}/u;
/** Emoji sequences join with U+200D, so that one is allowed in descriptions and subjects. */
const hasInvisible = (text: string, allowJoiner = false): boolean =>
  INVISIBLE.test(allowJoiner ? text.replace(/‍/g, "") : text);

/** True when the text holds a control character (line breaks, tabs, NUL, DEL). */
function hasControl(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x20 || c === 0x7f) return true;
  }
  return false;
}
const HAS_SPACE = /\s/;

function checkUrl(value: string): string | undefined {
  if (value === "") return "Type the web address this link should go to.";
  if (value.length > 2000) return "That address is too long (the limit is 2000 characters).";
  if (HAS_SPACE.test(value) || UNSAFE.test(value) || hasControl(value) || value.includes("\\")) {
    return "The address can not contain spaces, quotes, angle brackets, backslashes or line breaks.";
  }
  if (hasInvisible(value))
    return "The address can not contain invisible or direction-changing characters.";
  if (value.includes("%%")) return "The address can not contain personalization code (%%).";
  if (!/^https:\/\//i.test(value)) return "The address must start with https://.";
  const parsed = parseHttpUrl(value);
  if (parsed === null || parsed.userinfo !== null || parsed.host === "") {
    return "That does not look like a normal web address.";
  }
  const host = parsed.host.toLowerCase();
  // plain ASCII names with a real top-level name: no lookalike letters, no underscores, no bare IPs
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || !/\.([a-z]{2,}|xn--[a-z0-9-]+)$/.test(host)) {
    return "That web address does not look right. Use a normal name such as www.example.com.";
  }
  if (parsed.port !== null && !(/^\d{1,5}$/.test(parsed.port) && Number(parsed.port) <= 65535)) {
    return "The port in that address is not valid.";
  }
  if (isPrivateOrInternalHost(host)) {
    return "That address is local or internal, so subscribers could not open it.";
  }
  if (isApexHost(host)) {
    return "Use the https://www. form of the address (for example https://www.example.com/sale).";
  }
  return undefined;
}

const FILE_LIKE = /\.(jpe?g|png|gif|webp|svg|bmp|tiff?)$/i;
const GENERIC_ALT = /^(image|photo|picture|img|graphic)\d*$/i;

function checkAlt(value: string): string | undefined {
  if (value === "") return "Describe what the image shows in a few words.";
  if (value.length > 125) return "Keep the description to 125 characters or fewer.";
  if (UNSAFE.test(value.replace(/'/g, "")) || hasControl(value)) {
    return "The description can not contain double quotes, angle brackets or line breaks.";
  }
  if (value.includes("%%")) return "The description can not contain personalization code (%%).";
  if (hasInvisible(value, true))
    return "The description can not contain invisible or direction-changing characters.";
  if (FILE_LIKE.test(value) || GENERIC_ALT.test(value)) {
    return "That still reads like a file name or a placeholder. Describe what the picture shows.";
  }
  return undefined;
}

/** A new subject: one plain line the person typed. Returns the reason it can not be used, if any. */
export function validateSubject(value: string): string | undefined {
  const v = value.trim();
  if (v === "") return "Type the new subject line.";
  if (v.length > 300) return "That subject is too long (the limit is 300 characters).";
  if (hasControl(v)) return "The subject must be one line of plain text.";
  if (hasInvisible(v, true))
    return "The subject can not contain invisible or direction-changing characters.";
  if (v.includes("%%")) return "Personalization code (%%) is not accepted here; type plain text.";
  return undefined;
}

const escapeAttr = (v: string): string => v.replace(/&/g, "&amp;");

const within = (outer: { start: number; end: number }, span: { start: number; end: number }) =>
  outer.start <= span.start && span.end <= outer.end;

/**
 * Turn a typed value into a proposed patch for `finding`, or say plainly why not. `doc` is the parse
 * of the ORIGINAL text, because findings and patches are in original coordinates.
 */
export function buildGuidedPatch(
  doc: ParsedDocument,
  finding: Finding,
  value: string,
): GuidedResult {
  const kind = GUIDED_RULES[finding.ruleId];
  if (kind === undefined || finding.source !== "rule") {
    return refuse("This finding can not be fixed by typing a value.");
  }
  if (kind === "subject") {
    return refuse("The subject line is not part of the HTML. Use the subject form to change it.");
  }
  const typed = value.trim();
  const problem = kind === "url" ? checkUrl(typed) : checkAlt(typed);
  if (problem !== undefined) return refuse(problem);

  let start: number;
  let end: number;
  let replacement: string;
  let reason: string;

  if (kind === "url") {
    const link = doc.links.find((l) => within(l.href, finding.span));
    if (!link) return refuse("The link this finding pointed at is no longer in the email.");
    start = link.href.start;
    end = link.href.end;
    replacement = `href="${escapeAttr(typed)}"`;
    reason = "Use the address you typed for this link.";
  } else {
    const img = doc.images.find((i) => within(i.tag, finding.span));
    if (!img) return refuse("The image this finding pointed at is no longer in the email.");
    if (img.alt) {
      start = img.alt.start;
      end = img.alt.end;
    } else {
      const tagName = doc.html.slice(img.tag.start + 1, img.tag.start + 4).toLowerCase();
      if (tagName !== "img") return refuse("This image tag could not be read safely.");
      start = img.tag.start + 4;
      end = start;
    }
    const attr = `alt="${escapeAttr(typed)}"`;
    replacement = img.alt ? attr : ` ${attr}`;
    reason = "Use the description you typed as the image's alt text.";
  }

  const expected = doc.html.slice(start, end);
  // an edit that would cut through code the person did not mean to replace is not offered
  for (const r of doc.regions) {
    if (r.start < end && start < r.end) {
      return refuse(
        "That part of the email contains personalization or AMPscript code, so it can not be replaced here.",
      );
    }
  }
  return {
    ok: true,
    patch: {
      id: `g-${stableId("GUIDED", finding.id, start, end, replacement)}`,
      findingId: finding.id,
      start,
      end,
      expected,
      replacement,
      reason,
      risk: "low",
      origin: "rule",
      state: "proposed",
    },
  };
}
