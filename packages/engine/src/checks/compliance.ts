import { propose } from "./helpers.js";
import type { Check, CheckContext } from "./types.js";

/** Compliance checks: unsubscribe (CMP-001, Phase 1 blocker) and physical address (CMP-002). */

const docEnd = (ctx: CheckContext) => ({ start: ctx.doc.html.length, end: ctx.doc.html.length });

const insideComment = (ctx: CheckContext, start: number, end: number): boolean =>
  ctx.doc.comments.some((c) => start >= c.start && end <= c.end);

export const unsubscribeCheck: Check = {
  name: "unsubscribe",
  run(ctx) {
    const hasSystemString = ctx.doc.regions.some(
      (r) =>
        r.kind === "system" &&
        r.name?.toLowerCase() === "unsub_center_url" &&
        !insideComment(ctx, r.start, r.end),
    );
    if (hasSystemString) return [];

    const brandUnsub = ctx.brand.utm.allowlist.filter((e) => /unsub/i.test(e));
    const hasLink = ctx.doc.links.some(
      (l) => /unsubscribe/i.test(l.text) || brandUnsub.includes((l.href.value ?? "").trim()),
    );
    if (hasLink) return [];

    return [
      propose(
        "CMP-001",
        docEnd(ctx),
        "There is no unsubscribe link. Every marketing email needs one, and sending without it can break the law.",
        { evidence: { reason: "missing" } },
      ),
    ];
  },
};

const ADDRESS_PATTERNS: RegExp[] = [
  /\b\d{5}(?:-\d{4})?\b/, // US ZIP
  /\b[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b/, // UK postcode
  /\b[A-Z]\d[A-Z]\s?\d[A-Z]\d\b/, // Canadian postcode
  /\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){1,4}(?:Street|St|Road|Rd|Avenue|Ave|Boulevard|Blvd|Lane|Ln|Drive|Dr|Way|Court|Ct|Place|Pl|Terrace|Square|Sq|Highway|Hwy)\b\.?/i,
  /\bP\.?\s?O\.?\s+Box\s+\d+/i, // PO box
  /\b(?:NSW|VIC|QLD|SA|WA|TAS|ACT|NT)\s+\d{4}\b/, // Australian state and postcode
  /\b\d{4}\s?[A-Z]{2}\b/, // Dutch postcode
  /〒\s?\d{3}-\d{4}/, // Japanese postal code
  /\b\d{1,5},?\s+(?:rue|avenue|boulevard|calle|avenida|via|viale|piazza|place)\s+[\p{L}'.-]+/iu, // French, Spanish, Italian streets
  /[\p{L}.-]{2,40}(?:straße|strasse)\s+\d{1,4}\b/iu, // German streets
];

/** Does this text read as a postal address (a ZIP or postcode, a street line, a PO box)? */
export function looksLikeAddress(text: string): boolean {
  return ADDRESS_PATTERNS.some((p) => p.test(text));
}

export const addressCheck: Check = {
  name: "address",
  run(ctx) {
    if (!ctx.brand.compliance.addressRequired) return [];
    const hasMemberString = ctx.doc.regions.some(
      (r) =>
        (r.kind === "system" || r.kind === "token") &&
        /^member_/i.test(r.name ?? "") &&
        !insideComment(ctx, r.start, r.end),
    );
    if (hasMemberString) return [];
    const hasAddressElement = ctx.doc.tags.some(
      (t) =>
        t.name === "address" &&
        t.closeStart !== undefined &&
        ctx.doc.textBlocks.some((b) => b.start >= t.end && b.end <= (t.closeStart as number)),
    );
    if (hasAddressElement) return [];
    const text = ctx.doc.textBlocks.map((b) => b.text).join("\n");
    if (ADDRESS_PATTERNS.some((p) => p.test(text))) return [];
    const lower = text.toLowerCase();
    if (ctx.brand.compliance.addressPhrases.some((p) => lower.includes(p.toLowerCase()))) return [];
    return [
      propose(
        "CMP-002",
        docEnd(ctx),
        "We could not find a physical mailing address. Most anti-spam laws require one in the footer.",
        { evidence: { reason: "missing" } },
      ),
    ];
  },
};
