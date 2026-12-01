import { insideAny, phraseRegex, propose } from "./helpers.js";
import { isTrackingOrSpacer } from "./images.js";
import type { Check, CheckContext, Proposal } from "./types.js";

/** TXT-001: leftover placeholder text in the visible copy. */

const FIELD_SPAN = { start: 0, end: 0 };

const PATTERNS: RegExp[] = [
  /lorem ipsum/gi,
  /\[\s*insert[^\]]{0,80}\]/gi,
  /\[\s*(?:first name|last name|name|company|link|date|offer|url)\s*\]/gi,
  /\bTODO\b/g,
  /\bTBD\b/g,
  /\bX{3,}(?:-X{3,})*\b/g,
  /\{\{[^{}]{1,60}\}\}/g, // {{first_name}}
  /\$\{[^{}]{1,60}\}/g, // ${customer.name}
  /&lt;&lt;[^&]{1,40}&gt;&gt;/gi, // <<FirstName>> as it appears in HTML text
  /\[object Object\]/g,
  /#(?:NAME\?|REF!|N\/A|VALUE!)/g, // spreadsheet errors pasted into copy
  /\byour (?:text|headline|content|copy) here\b/gi,
  /\b(?:headline|image|photo|logo|title|body copy|text) goes here\b/gi,
  /\binsert (?:text|image|photo|logo|link|copy|headline|subject)(?: line)? here\b/gi,
  /\bclick to edit\b/gi,
  /\b(?:sample|placeholder|dummy) text\b/gi,
];

const patternsFor = (ctx: CheckContext): RegExp[] => [
  ...PATTERNS,
  ...ctx.brand.content.extraLeftoverPhrases.map(phraseRegex),
];

export const leftoverTextCheck: Check = {
  name: "leftover-text",
  run(ctx) {
    const out: Proposal[] = [];
    const html = ctx.doc.html;
    const hidden = ctx.doc.regions.filter((r) => r.kind === "ampBlock" || r.kind === "mso");
    const seen = new Set<number>();
    const patterns = patternsFor(ctx); // built once, not per text block
    for (const block of ctx.doc.textBlocks) {
      const slice = html.slice(block.start, block.end);
      for (const re of patterns) {
        re.lastIndex = 0;
        for (const m of slice.matchAll(re)) {
          const start = block.start + (m.index ?? 0);
          const end = start + m[0].length;
          if (insideAny(hidden, start, end)) continue;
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

    // the subject and the preheader are copy too (not provided means nothing to check)
    for (const [field, value] of [
      ["subject", ctx.subject],
      ["preheader", ctx.preheader],
    ] as const) {
      if (!value) continue;
      for (const re of patterns) {
        re.lastIndex = 0;
        for (const m of value.matchAll(re)) {
          out.push(
            propose(
              "TXT-001",
              FIELD_SPAN,
              `The ${field} contains "${m[0]}", which looks like leftover placeholder text. Replace it with the final copy.`,
              { evidence: { field, text: m[0] } },
            ),
          );
        }
      }
    }

    // placeholder alt text on a content image, pointed at the alt value
    for (const img of ctx.doc.images) {
      if (isTrackingOrSpacer(img) || !img.alt?.value) continue;
      for (const re of patterns) {
        re.lastIndex = 0;
        const m = re.exec(img.alt.value);
        if (!m) continue;
        const start = img.alt.valueStart + m.index;
        out.push(
          propose(
            "TXT-001",
            { start, end: start + m[0].length },
            `The alt text "${m[0]}" looks like leftover placeholder text. Describe what the image shows.`,
            { evidence: { text: m[0], field: "alt" } },
          ),
        );
        break;
      }
    }
    return out;
  },
};
