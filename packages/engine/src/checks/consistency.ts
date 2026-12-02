import type { Span } from "../schema/index.js";
import { propose } from "./helpers.js";
import type { Check, CheckContext, Proposal } from "./types.js";

/**
 * Consistency checks (CONS-001, CONS-002): the same email says one thing in the subject and the
 * preheader and another in the body. Deterministic and conservative: it reads only plain visible
 * text (code and tokens are masked), compares only numbers it can read, and says nothing when a
 * value comes from personalization or a date has no year.
 */

/** Subject and preheader findings point at no place in the HTML; evidence.field says which. */
const FIELD_SPAN: Span = { start: 0, end: 0 };

interface Piece {
  /** The text to read, with code and tokens masked out. */
  text: string;
  /** Offset of `text` in the HTML, or null for the subject and the preheader. */
  at: number | null;
  field: "subject" | "preheader" | "body";
}

function pieces(ctx: CheckContext): Piece[] {
  const out: Piece[] = [];
  if (ctx.subject) out.push({ text: ctx.subject, at: null, field: "subject" });
  if (ctx.preheader) out.push({ text: ctx.preheader, at: null, field: "preheader" });
  for (const b of ctx.doc.textBlocks) {
    out.push({ text: ctx.doc.masked.slice(b.start, b.end), at: b.start, field: "body" });
  }
  return out;
}

// ---- CONS-001: the offer ---------------------------------------------------------------------

interface Offer {
  value: number;
  upTo: boolean;
  text: string;
  field: Piece["field"];
  start: number | null;
}

/** "save 30%", "take up to 20% off", "15% discount": a percentage said as an offer, never a bare one. */
const OFFER =
  /\b(?:save|get|take|enjoy|extra)\s+(up to\s+)?(\d{1,3}(?:\.\d+)?)\s?%|(\bup to\s+)?(\d{1,3}(?:\.\d+)?)\s?%\s*(?:off|discount|savings?)\b/gi;

function offersIn(piece: Piece): Offer[] {
  const found: Offer[] = [];
  OFFER.lastIndex = 0;
  for (const m of piece.text.matchAll(OFFER)) {
    const value = Number(m[2] ?? m[4]);
    if (!Number.isFinite(value) || value <= 0 || value > 100) continue;
    found.push({
      value,
      upTo: Boolean(m[1] ?? m[3]),
      text: m[0].trim(),
      field: piece.field,
      start: piece.at === null ? null : piece.at + (m.index ?? 0),
    });
  }
  return found;
}

export const offerConsistencyCheck: Check = {
  name: "consistency-offer",
  run(ctx) {
    const all = pieces(ctx).flatMap(offersIn);
    const head = all.filter((o) => o.field !== "body");
    const body = all.filter((o) => o.field === "body");
    if (head.length === 0 || body.length === 0) return []; // nothing to compare
    const out: Proposal[] = [];
    for (const h of head) {
      const agrees = h.upTo
        ? body.every((b) => b.value <= h.value)
        : body.some((b) => b.value === h.value);
      if (agrees) continue;
      const bodySays = [...new Set(body.map((b) => `${b.value}%`))].join(" and ");
      out.push(
        propose(
          "CONS-001",
          FIELD_SPAN,
          `The ${h.field} says "${h.text}", but the email body says ${bodySays}. Make the offer match everywhere.`,
          { evidence: { field: h.field, text: h.text, bodyValues: body.map((b) => b.value) } },
        ),
      );
    }
    return out;
  },
};

// ---- CONS-002: weekday and date --------------------------------------------------------------

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const WEEKDAY_RE =
  "(Mon(?:day)?|Tue(?:s(?:day)?)?|Wed(?:nesday)?|Thu(?:r(?:s(?:day)?)?)?|Fri(?:day)?|Sat(?:urday)?|Sun(?:day)?)";
const MONTH_RE =
  "(Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const DATE = new RegExp(
  `\\b${WEEKDAY_RE}\\.?,?[ \\t]+${MONTH_RE}\\.?[ \\t]+(\\d{1,2})(?:st|nd|rd|th)?,?[ \\t]+(\\d{4})\\b`,
  "gi",
);

export const weekdayDateCheck: Check = {
  name: "consistency-weekday",
  run(ctx) {
    const out: Proposal[] = [];
    for (const piece of pieces(ctx)) {
      DATE.lastIndex = 0;
      for (const m of piece.text.matchAll(DATE)) {
        const [, weekday, month, dayText, yearText] = m as unknown as [
          string,
          string,
          string,
          string,
          string,
        ];
        const monthIndex = MONTHS.indexOf(month.slice(0, 3).toLowerCase());
        const day = Number(dayText);
        const year = Number(yearText);
        const date = new Date(Date.UTC(year, monthIndex, day));
        // a date that does not exist (February 30) can not be judged
        if (monthIndex < 0 || date.getUTCMonth() !== monthIndex || date.getUTCDate() !== day)
          continue;
        const actual = WEEKDAYS[date.getUTCDay()] as string;
        if (actual.startsWith(weekday.slice(0, 3).toLowerCase())) continue;
        const start = piece.at === null ? null : piece.at + (m.index ?? 0);
        const name = actual.charAt(0).toUpperCase() + actual.slice(1);
        out.push(
          propose(
            "CONS-002",
            start === null ? FIELD_SPAN : { start, end: start + m[0].length },
            `"${m[0]}" does not add up: ${month} ${day}, ${year} is a ${name}. Check the day and the date.`,
            {
              evidence: {
                ...(piece.field === "body" ? {} : { field: piece.field }),
                text: m[0],
                expected: name,
              },
            },
          ),
        );
      }
    }
    return out;
  },
};
