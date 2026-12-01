import { isTrackingOrSpacer } from "./images.js";
import { insideAny, phraseRegex, propose } from "./helpers.js";
import type { Check, CheckContext, Proposal } from "./types.js";

/**
 * Spam-risk heuristics. SPAM-001 is info only until tuned on a corpus (SPEC Appendix B) and can
 * never be a blocker. SPAM-002 warns as the email nears Gmail's ~102 KB clipping size.
 */

const TRIGGERS: RegExp[] = [
  /\bact now\b/gi,
  /\bwinner\b/gi,
  /\byou(?:'ve| have)? won\b/gi,
  /\bcongratulations\b/gi,
  /\b100% free\b/gi,
  /\brisk[- ]free\b/gi,
  /\bguarantee(?:d)?\b/gi,
  /\bno obligation\b/gi,
  /\burgent\b/gi,
  /\blimited time\b/gi,
  /\bbuy now\b/gi,
  /\bmake money\b/gi,
  /\bcash bonus\b/gi,
  /\bfree\s*!+/gi,
  /\${3,}/g,
  /\border now\b/gi,
  /\bspecial promotion\b/gi,
  /\bwhile supplies last\b/gi,
  /\bno credit check\b/gi,
  /\bonce in a lifetime\b/gi,
  /\bdouble your\b/gi,
  /\bthis is not spam\b/gi,
  /\bearn extra (?:cash|money|income)\b/gi,
  /\bpre-?approved\b/gi,
  /\bas seen on\b/gi,
  /\bwhat are you waiting for\b/gi,
];

const FIELD_SPAN = { start: 0, end: 0 };

const docEnd = (ctx: CheckContext) => ({ start: ctx.doc.html.length, end: ctx.doc.html.length });
const wordCount = (ctx: CheckContext): number =>
  ctx.doc.textBlocks.reduce((n, b) => n + b.text.split(/\s+/).filter(Boolean).length, 0);

export const spamSignalsCheck: Check = {
  name: "spam-signals",
  run(ctx) {
    const out: Proposal[] = [];
    const html = ctx.doc.html;
    const hidden = ctx.doc.regions.filter((r) => r.kind === "ampBlock" || r.kind === "mso");
    const seen = new Set<number>();
    const allowed = ctx.brand.spam.allowedPhrases.map((p) => p.toLowerCase());
    const patterns = [...TRIGGERS, ...ctx.brand.spam.extraPhrases.map(phraseRegex)];
    for (const block of ctx.doc.textBlocks) {
      const slice = html.slice(block.start, block.end);
      for (const re of patterns) {
        re.lastIndex = 0;
        for (const m of slice.matchAll(re)) {
          const start = block.start + (m.index ?? 0);
          const end = start + m[0].length;
          if (insideAny(hidden, start, end) || seen.has(start)) continue;
          if (allowed.includes(m[0].toLowerCase())) continue;
          seen.add(start);
          out.push(
            propose(
              "SPAM-001",
              { start, end },
              `"${m[0]}" is a phrase spam filters often watch for.`,
              {
                evidence: { reason: "trigger-phrase", text: m[0] },
              },
            ),
          );
        }
      }
    }

    const words = wordCount(ctx);
    const contentImages = ctx.doc.images.filter((i) => !isTrackingOrSpacer(i)).length;
    if (contentImages > 0 && words < ctx.brand.spam.imageOnlyWords) {
      out.push(
        propose(
          "SPAM-001",
          docEnd(ctx),
          `This email is mostly images (${contentImages} image${contentImages === 1 ? "" : "s"}, ${words} words of text). Image-heavy emails are more likely to be filtered.`,
          { evidence: { reason: "image-heavy", images: contentImages, words } },
        ),
      );
    }
    const links = ctx.doc.links.length;
    const density = ctx.brand.spam.linkDensity;
    if (links >= density.minLinks && links / Math.max(words, 1) > density.ratio) {
      out.push(
        propose(
          "SPAM-001",
          docEnd(ctx),
          `This email has ${links} links for ${words} words of text, which can look like spam.`,
          { evidence: { reason: "link-density", links, words } },
        ),
      );
    }

    // shouting and exclamation marks in the visible copy
    const plain = ctx.doc.textBlocks.map((b) => b.text.replace(/%%[^%]*%%/g, " ")).join(" ");
    const loud = plain.match(/\b[A-Z]{4,}\b/g) ?? [];
    if (loud.length >= 5 && loud.length / Math.max(words, 1) >= 0.1) {
      out.push(
        propose(
          "SPAM-001",
          docEnd(ctx),
          `${loud.length} words are written in ALL CAPS, which readers and spam filters treat as shouting.`,
          { evidence: { reason: "shouting", words: loud.length } },
        ),
      );
    }
    const bangs = (plain.match(/!/g) ?? []).length;
    if (bangs >= 5) {
      out.push(
        propose(
          "SPAM-001",
          docEnd(ctx),
          `The copy has ${bangs} exclamation marks, which can look like spam.`,
          { evidence: { reason: "exclamation-heavy", count: bangs } },
        ),
      );
    }

    // trigger phrases in the subject line
    if (ctx.subject) {
      for (const re of patterns) {
        re.lastIndex = 0;
        for (const m of ctx.subject.matchAll(re)) {
          if (allowed.includes(m[0].toLowerCase())) continue;
          out.push(
            propose(
              "SPAM-001",
              FIELD_SPAN,
              `"${m[0]}" in the subject is a phrase spam filters often watch for.`,
              { evidence: { reason: "trigger-phrase", field: "subject", text: m[0] } },
            ),
          );
        }
      }
    }
    return out;
  },
};

const KB = 1024;
const encoder = new TextEncoder();
const byteLength = (text: string): number => encoder.encode(text).length;

/** Where the first unsubscribe link or string starts (a character offset), if the email has one. */
function firstUnsubscribe(ctx: CheckContext): number | undefined {
  const comments = ctx.doc.comments;
  let first: number | undefined;
  const note = (at: number): void => {
    if (first === undefined || at < first) first = at;
  };
  for (const r of ctx.doc.regions) {
    if (
      r.kind === "system" &&
      r.name?.toLowerCase() === "unsub_center_url" &&
      !insideAny(comments, r.start, r.end)
    ) {
      note(r.start);
    }
  }
  const brandUnsub = ctx.brand.utm.allowlist.filter((e) => /unsub/i.test(e));
  for (const l of ctx.doc.links) {
    if (/unsubscribe/i.test(l.text) || brandUnsub.includes((l.href.value ?? "").trim())) {
      note(l.start);
    }
  }
  return first;
}

/** How many images are embedded in the HTML itself as data: addresses, and the bytes they take. */
function embeddedImages(html: string): { count: number; bytes: number } {
  let count = 0;
  let bytes = 0;
  for (const m of html.matchAll(/data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/gi)) {
    count += 1;
    bytes += m[0].length;
  }
  return { count, bytes };
}

export const sizeCheck: Check = {
  name: "size",
  run(ctx) {
    const html = ctx.doc.html;
    const bytes = byteLength(html);
    const { warnKb, clipKb } = ctx.brand.size;
    if (bytes < warnKb * KB) return [];

    const kb = Math.round((bytes / KB) * 10) / 10;
    const images = embeddedImages(html);
    const embedded = images.bytes;
    const embeddedNote =
      embedded >= 5 * KB
        ? ` Embedded ${images.count > 1 ? "images take" : "image takes"} up about ${Math.round(embedded / KB)} KB of that, so linking the images instead would shrink it.`
        : "";
    const evidence: Record<string, unknown> = {
      bytes,
      ...(embedded >= 5 * KB ? { embeddedImageBytes: embedded } : {}),
    };

    if (bytes >= clipKb * KB) {
      const at = firstUnsubscribe(ctx);
      const clipped = at !== undefined ? byteLength(html.slice(0, at)) >= clipKb * KB : undefined;
      const fate =
        clipped === undefined
          ? "."
          : clipped
            ? ", including the unsubscribe link."
            : ". The unsubscribe link comes before that point, so it should stay.";
      return [
        propose(
          "SPAM-002",
          docEnd(ctx),
          `The email is ${kb} KB. Gmail clips emails over about ${clipKb} KB, so everything after that point will be cut off${fate}${embeddedNote}`,
          {
            evidence: {
              ...evidence,
              level: "clipped",
              ...(clipped === undefined ? {} : { unsubscribeClipped: clipped }),
            },
          },
        ),
      ];
    }
    return [
      propose(
        "SPAM-002",
        docEnd(ctx),
        `The email is ${kb} KB, close to the ${clipKb} KB point where Gmail starts cutting emails off.${embeddedNote}`,
        { evidence: { ...evidence, level: "near-limit" } },
      ),
    ];
  },
};
