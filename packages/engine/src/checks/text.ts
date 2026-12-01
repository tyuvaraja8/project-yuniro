import { phraseRegex, propose } from "./helpers.js";
import type { Check, Proposal } from "./types.js";

/** TXT-001: leftover placeholder text in the visible copy. */

const PATTERNS: RegExp[] = [
  /lorem ipsum/gi,
  /\[\s*insert[^\]]*\]/gi,
  /\[\s*(?:first name|last name|name|company|link|date|offer|url)\s*\]/gi,
  /\bTODO\b/g,
  /\bTBD\b/g,
  /\bX{3,}(?:-X{3,})*\b/g,
];

export const leftoverTextCheck: Check = {
  name: "leftover-text",
  run(ctx) {
    const out: Proposal[] = [];
    const html = ctx.doc.html;
    const hidden = ctx.doc.regions.filter((r) => r.kind === "ampBlock" || r.kind === "mso");
    const seen = new Set<number>();
    for (const block of ctx.doc.textBlocks) {
      const slice = html.slice(block.start, block.end);
      for (const re of [...PATTERNS, ...ctx.brand.content.extraLeftoverPhrases.map(phraseRegex)]) {
        re.lastIndex = 0;
        for (const m of slice.matchAll(re)) {
          const start = block.start + (m.index ?? 0);
          const end = start + m[0].length;
          if (hidden.some((r) => start >= r.start && end <= r.end)) continue;
          if (seen.has(start)) continue;
          seen.add(start);
          out.push(
            propose(
              "TXT-001",
              { start, end },
              `"${m[0]}" looks like leftover placeholder text. Replace it with the final copy.`,
              { evidence: { text: m[0] } },
            ),
          );
        }
      }
    }
    return out;
  },
};
