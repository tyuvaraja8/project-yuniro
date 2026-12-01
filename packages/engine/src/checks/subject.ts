import { propose } from "./helpers.js";
import type { Check, Proposal } from "./types.js";

/**
 * Subject and preheader checks. Both are optional inputs: a missing or blank value is
 * "not provided" and produces no finding at all, so it can never block (SPEC section 8).
 * These findings point at the field (span {0,0}) because the text is not in the HTML.
 */

const FIELD_SPAN = { start: 0, end: 0 };
const chars = (s: string): number => Array.from(s).length;
const normalize = (s: string): string => s.toLowerCase().replace(/\s+/g, " ").trim();

export const subjectCheck: Check = {
  name: "subject",
  run(ctx) {
    const subject = ctx.subject;
    if (!subject || subject.trim() === "") return [];
    const out: Proposal[] = [];
    const length = chars(subject);
    const { warnAt, blockAt } = ctx.brand.subject;

    if (length > blockAt) {
      out.push(
        propose(
          "SUBJ-002",
          FIELD_SPAN,
          `The subject line is ${length} characters, over the ${blockAt}-character limit. Most inboxes will cut it off.`,
          { evidence: { field: "subject", text: subject, length, limit: blockAt } },
        ),
      );
    } else if (length > warnAt) {
      out.push(
        propose(
          "SUBJ-001",
          FIELD_SPAN,
          `The subject line is ${length} characters. Aim for ${warnAt} or fewer so it is not cut off.`,
          { evidence: { field: "subject", text: subject, length, limit: warnAt } },
        ),
      );
    }

    const letters = Array.from(subject).filter((c) => /\p{L}/u.test(c));
    const upper = letters.filter((c) => c !== c.toLowerCase() && c === c.toUpperCase());
    if (letters.length >= 8 && upper.length / letters.length > 0.6) {
      out.push(
        propose(
          "SUBJ-003",
          FIELD_SPAN,
          "The subject line is mostly capital letters, which looks like shouting and can trigger spam filters.",
          {
            evidence: { field: "subject", kind: "all-caps", text: `all-caps: ${subject}` },
          },
        ),
      );
    }
    const punct = /[!?]{2,}/.exec(subject);
    if (punct) {
      out.push(
        propose(
          "SUBJ-003",
          FIELD_SPAN,
          `The subject line has repeated punctuation (${punct[0]}), which can look like spam.`,
          {
            evidence: { field: "subject", kind: "repeated-punctuation", text: punct[0] },
          },
        ),
      );
    }
    const token = /%%[^%]*%%/.exec(subject) ?? (subject.includes("%%") ? ["%%"] : null);
    if (token) {
      out.push(
        propose(
          "SUBJ-003",
          FIELD_SPAN,
          "The subject line contains a personalization token. If the value is empty the subject will look broken.",
          {
            evidence: { field: "subject", kind: "token", text: token[0] },
          },
        ),
      );
    }
    return out;
  },
};

export const preheaderCheck: Check = {
  name: "preheader",
  run(ctx) {
    const pre = ctx.preheader;
    if (!pre || pre.trim() === "") return [];
    const out: Proposal[] = [];
    const length = chars(pre);
    const warnAt = ctx.brand.preheader.warnAt;
    if (length > warnAt) {
      out.push(
        propose(
          "PRE-001",
          FIELD_SPAN,
          `The preheader is ${length} characters. Keep it under ${warnAt} so it is not cut off.`,
          {
            evidence: { field: "preheader", reason: "too-long", text: pre, length },
          },
        ),
      );
    }
    const subject = ctx.subject?.trim();
    if (subject) {
      const a = normalize(pre);
      const b = normalize(subject);
      const shortest = Math.min(a.length, b.length);
      let common = 0;
      while (common < shortest && a[common] === b[common]) common++;
      // equal, or opens by repeating most of the shorter text (a different ending still counts)
      const repeats = a === b || (common >= 10 && common / shortest >= 0.6);
      if (repeats) {
        out.push(
          propose(
            "PRE-001",
            FIELD_SPAN,
            "The preheader repeats the subject line. Use it to add something new.",
            {
              evidence: { field: "preheader", reason: "repeats-subject", text: pre },
            },
          ),
        );
      }
    }
    return out;
  },
};
