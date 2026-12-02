import { ampscriptFallbackAt } from "../checks/tokens.js";
import { isVagueLinkText } from "../checks/a11y.js";
import { contrastRatio, parseColor } from "../checks/color.js";
import { looksLikeAddress } from "../checks/compliance.js";
import { stableId } from "../checks/helpers.js";
import { isApexHost, isPrivateOrInternalHost, parseHttpUrl } from "../checks/url.js";
import type { ParsedDocument } from "../parser/parse.js";
import { currentToOriginal, insertionPointToOriginal, type PatchState } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import type { PlatformProfile } from "../profiles/types.js";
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

export type GuidedKind =
  | "url"
  | "alt"
  | "subject"
  | "preheader"
  | "fallback"
  | "text"
  | "linktext"
  | "size"
  | "color"
  | "heading"
  | "address"
  | "unsubscribe";

/** The rules that can be fixed with a typed value, and what kind of value each takes. */
export const GUIDED_RULES: Readonly<Record<string, GuidedKind>> = {
  "LINK-001": "url",
  "LINK-002": "url",
  "LINK-003": "url",
  "LINK-005": "url",
  "LINK-007": "url",
  "LINK-008": "url",
  "LINK-009": "url",
  "LINK-010": "url",
  "LINK-011": "url",
  "TXT-001": "text",
  "SPAM-001": "text",
  "CONS-002": "text",
  "A11Y-002": "linktext",
  "A11Y-003": "heading",
  "CMP-001": "unsubscribe",
  "CMP-002": "address",
  "PRE-001": "preheader",
  "SUBJ-003": "subject",
  "IMG-001": "alt",
  "IMG-002": "alt",
  "SUBJ-001": "subject",
  "SUBJ-002": "subject",
  "TOK-001": "fallback",
};

/**
 * What a finding takes: a rule finding by its rule, an AI finding always plain wording (the person
 * writes the replacement; the AI never proposes or applies anything).
 */
/** Rules that can also be found in the subject, the preheader or an image's alt text. */
const FIELD_RULES = new Set([
  "SUBJ-001",
  "SUBJ-002",
  "SUBJ-003",
  "PRE-001",
  "TXT-001",
  "SPAM-001",
  "CONS-001",
  "CONS-002",
]);

export const guidedKindOf = (f: Finding): GuidedKind | undefined => {
  if (f.source === "llm") return f.span.end > f.span.start ? "text" : undefined;
  // small text and low contrast share a rule: a number fixes the first, a color the second
  if (f.ruleId === "A11Y-005") {
    return f.evidence?.kind === "font-size"
      ? "size"
      : f.evidence?.kind === "contrast"
        ? "color"
        : undefined;
  }
  // a finding about the subject or preheader (whichever rule found it) is fixed in that field's form
  const field = f.evidence?.field;
  if (FIELD_RULES.has(f.ruleId)) {
    if (field === "subject") return "subject";
    if (field === "preheader") return "preheader";
    if (field === "alt" && f.ruleId === "TXT-001") return "alt";
  }
  const kind = GUIDED_RULES[f.ruleId];
  // wording in the page needs a real span; a placeholder in the subject or preheader has none
  if (kind === "text" && f.span.end <= f.span.start) return undefined;
  return kind;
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
  preheader: {
    label: "New preheader",
    hint: "The preview line after the subject. About 40 to 100 characters, and it should add something new",
  },
  color: {
    label: "Text color",
    hint: "A hex color such as #222222. It must be dark enough to read on the background",
  },
  heading: {
    label: "Heading level (1 to 6)",
    hint: "Use the level right after the heading above it, so no level is skipped",
  },
  address: {
    label: "Your postal address",
    hint: "One line, for example 100 Sample Street, Springfield, ST 12345. It is added as a paragraph at the end of the email",
  },
  unsubscribe: {
    label: "Unsubscribe address",
    hint: "https://www... or the platform's own unsubscribe string. It is added as a link at the end of the email",
  },
  fallback: {
    label: "Text to show when this value is empty",
    hint: "For example: friend, or valued customer. Up to 100 characters, no quotes",
  },
  linktext: {
    label: "What should this link say?",
    hint: "Say where it goes, for example: Shop the spring sale. Up to 80 characters",
  },
  size: {
    label: "Font size in pixels",
    hint: "A number from 10 to 72. 14 or 16 is a good size for body text",
  },
  text: {
    label: "Your replacement wording",
    hint: "Replaces exactly the highlighted words. Plain text only; it never touches code",
  },
};

/** The open findings that can be fixed by typing a value. */
export function guidedOffers(findings: readonly Finding[]): GuidedOffer[] {
  const offers: GuidedOffer[] = [];
  for (const f of findings) {
    const kind = guidedKindOf(f);
    if (kind === undefined || f.status !== "open") continue;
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

/** A new subject or preheader: one plain line the person typed. Returns why it can not be used, if any. */
export function validateLine(value: string, what = "line"): string | undefined {
  const v = value.trim();
  if (v === "") return `Type the new ${what}.`;
  if (v.length > 300) return `That ${what} is too long (the limit is 300 characters).`;
  if (hasControl(v)) return `The ${what} must be one line of plain text.`;
  if (hasInvisible(v, true))
    return `The ${what} can not contain invisible or direction-changing characters.`;
  if (v.includes("%%")) return "Personalization code (%%) is not accepted here; type plain text.";
  return undefined;
}

export const validateSubject = (value: string): string | undefined =>
  validateLine(value, "subject");
export const validatePreheader = (value: string): string | undefined =>
  validateLine(value, "preheader");

const escapeAttr = (v: string): string => v.replace(/&/g, "&amp;");
const escapeText = (v: string): string =>
  v.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** What to show when a personalization value is empty (it goes inside an AMPscript string). */
function checkFallback(value: string): string | undefined {
  if (value === "") return "Type the text to show when this value is empty.";
  if (value.length > 100) return "Keep the fallback to 100 characters or fewer.";
  if (/["<>\\]/.test(value) || hasControl(value)) {
    return "The fallback can not contain double quotes, backslashes, angle brackets or line breaks.";
  }
  if (value.includes("%%")) return "The fallback can not contain personalization code (%%).";
  if (hasInvisible(value, true))
    return "The fallback can not contain invisible or direction-changing characters.";
  return undefined;
}

/** What a link should say: plain words about where it goes, not another vague phrase. */
function checkLinkText(value: string): string | undefined {
  if (value === "") return "Type what the link should say.";
  if (value.length > 80) return "Keep the link text to 80 characters or fewer.";
  if (hasControl(value)) return "The link text must be one line of plain text.";
  if (value.includes("%%")) return "The link text can not contain personalization code (%%).";
  if (hasInvisible(value, true))
    return "The link text can not contain invisible or direction-changing characters.";
  if (isVagueLinkText(value)) {
    return "That is still vague. Say where the link goes, for example: Shop the spring sale.";
  }
  return undefined;
}

/** A font size in pixels: a plain number, one decimal at most. */
function checkSize(value: string): string | undefined {
  if (!/^\d{1,2}(\.\d)?$/.test(value)) {
    return "Type just a number of pixels, for example 14 or 16 (no units).";
  }
  const n = Number(value);
  if (n < 10 || n > 72) return "Use a size between 10 and 72 pixels.";
  return undefined;
}

const HEX_COLOR = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** A text color: a plain hex value, nothing that could carry other styles. */
function checkColor(value: string): string | undefined {
  if (!HEX_COLOR.test(value)) return "Type a hex color such as #222222 (a # and 3 or 6 digits).";
  return undefined;
}

/** A postal address: one plain line that reads like one, with no markup. */
function checkAddress(value: string): string | undefined {
  if (value === "") return "Type your postal address.";
  if (value.length > 200) return "Keep the address to 200 characters or fewer.";
  if (hasControl(value)) return "The address must be one line.";
  if (/[<>]/.test(value)) return "The address can not contain angle brackets.";
  if (value.includes("%%")) return "The address can not contain personalization code (%%).";
  if (hasInvisible(value, true))
    return "The address can not contain invisible or direction-changing characters.";
  if (!looksLikeAddress(value)) {
    return "That does not read like a postal address. Include a street line and a ZIP or postcode, for example 100 Sample Street, Springfield, ST 12345.";
  }
  return undefined;
}

/** The unsubscribe target: an https address, or this platform's own unsubscribe string. */
function checkUnsubscribe(value: string, profile: PlatformProfile): string | undefined {
  if (value === "") return "Type the address people should go to to unsubscribe.";
  const token = /^%%([A-Za-z0-9_]+)%%$/.exec(value);
  if (value.startsWith("%%")) {
    const name = token?.[1]?.toLowerCase();
    if (name && name.includes("unsub") && profile.systemStrings.includes(name)) return undefined;
    return "Only this platform's own unsubscribe string is accepted in place of a web address.";
  }
  return checkUrl(value);
}

/** Replacement wording for text an AI flagged: plain words, one line, no code. */
function checkText(value: string): string | undefined {
  if (value === "") return "Type the wording that should replace the highlighted text.";
  if (value.length > 500) return "Keep the wording to 500 characters or fewer.";
  if (hasControl(value)) return "The wording must be one line of plain text.";
  if (value.includes("%%")) return "The wording can not contain personalization code (%%).";
  if (hasInvisible(value, true))
    return "The wording can not contain invisible or direction-changing characters.";
  return undefined;
}

const within = (outer: { start: number; end: number }, span: { start: number; end: number }) =>
  outer.start <= span.start && span.end <= outer.end;

/**
 * Build the edit in the coordinates of `doc` (the finding's span must be a span of that same text).
 */
function buildInDoc(
  doc: ParsedDocument,
  finding: Finding,
  value: string,
  profile: PlatformProfile,
): GuidedResult {
  const kind = guidedKindOf(finding);
  if (kind === undefined) return refuse("This finding can not be fixed by typing a value.");
  if (kind === "subject" || kind === "preheader") {
    return refuse(`The ${kind} is not part of the HTML. Use the ${kind} form to change it.`);
  }
  const typed = (typeof value === "string" ? value : "").trim();
  const problem =
    kind === "url"
      ? checkUrl(typed)
      : kind === "alt"
        ? checkAlt(typed)
        : kind === "fallback"
          ? checkFallback(typed)
          : kind === "linktext"
            ? checkLinkText(typed)
            : kind === "size"
              ? checkSize(typed)
              : kind === "color"
                ? checkColor(typed)
                : kind === "heading"
                  ? /^[1-6]$/.test(typed)
                    ? undefined
                    : "Type a heading level from 1 to 6."
                  : kind === "address"
                    ? checkAddress(typed)
                    : kind === "unsubscribe"
                      ? checkUnsubscribe(typed, profile)
                      : checkText(typed);
  if (problem !== undefined) return refuse(problem);

  let start: number;
  let end: number;
  let replacement: string;
  let reason: string;
  let targetsRegion = false;
  let allowsSystemString: string | undefined;

  if (kind === "fallback") {
    // the one edit allowed to replace protected text: exactly one `%%Name%%` token, by itself
    const region = doc.regions.find(
      (r) =>
        (r.kind === "token" || r.kind === "inlineAmp") &&
        r.closed &&
        r.start === finding.span.start &&
        r.end === finding.span.end,
    );
    const wrapper =
      region?.kind === "inlineAmp"
        ? ampscriptFallbackAt(doc, region.start, doc.html.slice(region.start + 3, region.end - 3))
        : undefined;
    if (region?.kind === "inlineAmp" && wrapper) {
      start = region.start;
      end = region.end;
      replacement = `%%=${wrapper.wrap(typed)}=%%`;
      reason = `Show "${typed}" when ${wrapper.key} is empty.`;
    } else if (region?.kind === "token" && region.name && /^[A-Za-z_]\w*$/.test(region.name)) {
      start = region.start;
      end = region.end;
      replacement = `%%=IIF(Empty(AttributeValue("${region.name}")), "${typed}", AttributeValue("${region.name}"))=%%`;
      reason = `Show "${typed}" when ${region.name} is empty.`;
    } else {
      return refuse(
        "This output is not a single value (a personalization string, a variable or a data lookup), so a fallback can not be added here. Edit it in your source.",
      );
    }
    targetsRegion = true;
  } else if (kind === "linktext") {
    const link = doc.links.find(
      (l) => l.start === finding.span.start && l.end === finding.span.end,
    );
    if (!link || link.content === null) {
      return refuse(
        "The link this finding pointed at is no longer in the email, or has no closing tag.",
      );
    }
    if (/[<>]/.test(doc.html.slice(link.content.start, link.content.end))) {
      return refuse(
        "The words in this link sit inside other markup, so they can not be replaced here.",
      );
    }
    start = link.content.start;
    end = link.content.end;
    replacement = escapeText(typed);
    reason = "Use the link text you typed.";
  } else if (kind === "size") {
    const tag = doc.tags.find((t) => t.start === finding.span.start && t.end === finding.span.end);
    const style = tag?.attrs.find((a) => a.name === "style" && a.value !== null);
    const m = style ? /(font-size\s*:\s*)(\d+(?:\.\d+)?)px\b/i.exec(style.value as string) : null;
    if (!style || !m) {
      return refuse(
        "The size here is not written in pixels in the element itself (it may be em, a percentage, a point size or a style block), so edit it in your source.",
      );
    }
    start = style.valueStart + m.index + (m[1] as string).length;
    end = start + (m[2] as string).length + 2;
    replacement = `${typed}px`;
    reason = `Make this text ${typed}px.`;
  } else if (kind === "color") {
    const tag = doc.tags.find((t) => t.start === finding.span.start && t.end === finding.span.end);
    const style = tag?.attrs.find((a) => a.name === "style" && a.value !== null);
    // the text color is the `color:` declaration itself, not background-color or border-color
    // comments are blanked out (same length) so a `color:` inside one is never edited, and the LAST
    // declaration wins, as it does in a browser
    const css = style
      ? (style.value as string).replace(/\/\*[\s\S]*?\*\//g, (c) => " ".repeat(c.length))
      : "";
    const all = style ? [...css.matchAll(/(^|;)(\s*)color(\s*:\s*)([^;!]*)/gi)] : [];
    const m = all.length > 0 ? all[all.length - 1] : null;
    const old = m?.[4]?.trim() ?? "";
    if (!style || !m || old === "") {
      return refuse(
        "The text color is not set in this element's own style (it may come from a font tag, a class or a style block), so edit it in your source.",
      );
    }
    // it must really be readable on the background the check measured against
    const bg =
      typeof finding.evidence?.background === "string"
        ? parseColor(finding.evidence.background)
        : null;
    const required =
      typeof finding.evidence?.required === "number" ? finding.evidence.required : null;
    const wanted = parseColor(typed);
    if (bg && bg.a === 1 && wanted && required !== null) {
      const ratio = contrastRatio(wanted, bg);
      if (ratio < required) {
        return refuse(
          `That color has a contrast of ${(Math.floor(ratio * 10) / 10).toFixed(1)}:1 on ${finding.evidence?.background as string}; it needs at least ${required}:1 to be easy to read.`,
        );
      }
    }
    const lead = (m[4] as string).length - (m[4] as string).trimStart().length;
    start =
      style.valueStart +
      m.index +
      (m[1] as string).length +
      (m[2] as string).length +
      "color".length +
      (m[3] as string).length +
      lead;
    end = start + old.length;
    replacement = typed;
    reason = `Make the text color ${typed}.`;
  } else if (kind === "heading") {
    const at = doc.headings.findIndex((h) => h.tag.start === finding.span.start);
    const h = at >= 0 ? doc.headings[at] : undefined;
    if (!h || h.tag.closeStart === undefined) {
      return refuse(
        "The heading this finding pointed at is no longer in the email, or has no closing tag.",
      );
    }
    const level = Number(typed);
    const prev = at > 0 ? (doc.headings[at - 1] as { level: number }).level : undefined;
    if (level === h.level) return refuse("The heading already has that level.");
    if (prev !== undefined && level > prev + 1) {
      return refuse(`Use level ${prev + 1} or lower: the heading above it is level ${prev}.`);
    }
    const name = h.tag.name;
    const openAt = h.tag.start + 1;
    const closeAt = h.tag.closeStart + 2;
    if (
      doc.html.slice(openAt, openAt + name.length).toLowerCase() !== name ||
      doc.html.slice(closeAt, closeAt + name.length).toLowerCase() !== name
    ) {
      return refuse("This heading's tags could not be read safely.");
    }
    start = openAt;
    end = closeAt + name.length;
    replacement = `h${level}${doc.html.slice(openAt + name.length, closeAt)}h${level}`;
    reason = `Make this a level ${level} heading.`;
  } else if (kind === "address" || kind === "unsubscribe") {
    // added as a paragraph just before the end of the body: the closing tag the parser found, never a
    // text search (that could land in a script string, a comment, a longer tag name, or be shifted by
    // letters that change length when lowercased)
    const body = doc.tags.find((t) => t.name === "body");
    if (!body || body.closeStart === undefined || body.closeEnd === undefined) {
      return refuse(
        "This email has no closing body tag to add the footer before. Add it in your source.",
      );
    }
    const closing = body.closeStart;
    start = closing;
    end = closing;
    if (kind === "address") {
      // The address replaces the closing tag with itself plus the paragraph, while the unsubscribe link
      // is a plain insertion at the same point. The two touch but do not overlap, so either can go in
      // first, or both together; two insertions at one point could not be ordered.
      end = body.closeEnd;
      replacement = `<p>${escapeText(typed)}</p>${doc.html.slice(closing, end)}`;
      reason = "Add your postal address to the footer.";
    } else {
      const named = /^%%([A-Za-z0-9_]+)%%$/.exec(typed)?.[1]?.toLowerCase();
      const target = named ? `%%${named}%%` : typed;
      replacement = `<p><a href="${escapeAttr(target)}">Unsubscribe</a></p>`;
      reason = "Add an unsubscribe link to the footer.";
      if (named) allowsSystemString = named;
    }
  } else if (kind === "text") {
    const block = doc.textBlocks.find((b) => within(b, finding.span));
    if (!block || finding.span.end <= finding.span.start || finding.span.end > doc.html.length) {
      return refuse(
        "The highlighted words are not plain text in the email, so they can not be replaced here.",
      );
    }
    if (/[<>]/.test(doc.html.slice(finding.span.start, finding.span.end))) {
      return refuse("The highlighted part includes markup, so it can not be replaced here.");
    }
    // never cut an entity such as &amp; in half: the page would show a broken character
    const picked = doc.html.slice(finding.span.start, finding.span.end);
    const before = doc.html.slice(Math.max(0, finding.span.start - 12), finding.span.start);
    const after = doc.html.slice(finding.span.end, finding.span.end + 12);
    if (/&[#A-Za-z0-9]{1,10}$/.test(before) && /^[#A-Za-z0-9]{0,10};/.test(picked)) {
      return refuse(
        "The highlighted words start in the middle of a special character, so they can not be replaced here.",
      );
    }
    if (/&[#A-Za-z0-9]{0,10}$/.test(picked) && /^[#A-Za-z0-9]{0,10};/.test(after)) {
      return refuse(
        "The highlighted words end in the middle of a special character, so they can not be replaced here.",
      );
    }
    start = finding.span.start;
    end = finding.span.end;
    replacement = escapeText(typed);
    reason = "Use the wording you typed.";
  } else if (kind === "url") {
    // a finding points at the address itself, or (the "text shows another domain" one) at the whole link
    const link =
      doc.links.find((l) => within(l.href, finding.span)) ??
      doc.links
        .filter((l) => within(l, finding.span))
        .sort((a, b) => a.end - a.start - (b.end - b.start))[0];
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
  for (const r of targetsRegion ? [] : doc.regions) {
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
      ...(allowsSystemString ? { allowsSystemString } : {}),
    },
  };
}

/**
 * Turn a typed value into a proposed patch for `finding`, or say plainly why not.
 *
 * A finding's span is a span of the text it was found in. With no `state` that is the original text and
 * `doc` is its parse. Once ordinary fixes have been applied, findings point into the CURRENT text:
 * pass the parse of `state.current` as `doc` and the patch state, and the edit is worked out there and
 * then moved back to the original text, which is what every patch is written against. An edit that
 * would cut across text an applied fix already wrote is refused, never guessed.
 */
export function buildGuidedPatch(
  doc: ParsedDocument,
  finding: Finding,
  value: string,
  state?: PatchState,
  profile: PlatformProfile = sfmcProfile,
): GuidedResult {
  const built = buildInDoc(doc, finding, value, profile);
  if (!built.ok || state === undefined || state.applied.length === 0) return built;

  // an insertion (nothing replaced) may sit just before text an earlier edit kept as its tail
  const insertion = built.patch.start === built.patch.end;
  const start = insertion
    ? insertionPointToOriginal(state, built.patch.start)
    : currentToOriginal(state, built.patch.start, "start");
  const end = insertion ? start : currentToOriginal(state, built.patch.end, "end");
  const touched = (a: { start: number; end: number }): boolean =>
    start !== null && end !== null && a.start < end && start < a.end;
  if (
    start === null ||
    end === null ||
    end < start ||
    state.applied.some((a) => touched(a) || (start === end && start > a.start && start < a.end))
  ) {
    return refuse(
      "That part of the email was already changed by a fix you applied, so it can not be replaced here. Edit the current HTML in your source.",
    );
  }
  const expected = state.original.slice(start, end);
  return {
    ok: true,
    patch: {
      ...built.patch,
      id: `g-${stableId("GUIDED", finding.id, start, end, built.patch.replacement)}`,
      start,
      end,
      expected,
    },
  };
}
