import { isTrackingOrSpacer } from "./images.js";
import { phraseRegex, propose } from "./helpers.js";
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
];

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
          if (hidden.some((r) => start >= r.start && end <= r.end) || seen.has(start)) continue;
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
    return out;
  },
};

const KB = 1024;

export const sizeCheck: Check = {
  name: "size",
  run(ctx) {
    const bytes = new TextEncoder().encode(ctx.doc.html).length;
    const kb = Math.round((bytes / KB) * 10) / 10;
    const { warnKb, clipKb } = ctx.brand.size;
    if (bytes >= clipKb * KB) {
      return [
        propose(
          "SPAM-002",
          docEnd(ctx),
          `The email is ${kb} KB. Gmail clips emails over about ${clipKb} KB, so the end (including the unsubscribe link) will be cut off.`,
          { evidence: { level: "clipped", bytes } },
        ),
      ];
    }
    if (bytes >= warnKb * KB) {
      return [
        propose(
          "SPAM-002",
          docEnd(ctx),
          `The email is ${kb} KB, close to the ${clipKb} KB point where Gmail starts cutting emails off.`,
          { evidence: { level: "near-limit", bytes } },
        ),
      ];
    }
    return [];
  },
};
