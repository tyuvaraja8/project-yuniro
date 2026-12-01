import { getAttr, type ImageNode } from "../parser/parse.js";
import { propose } from "./helpers.js";
import type { Check, Proposal } from "./types.js";

/** Image checks (IMG-001, IMG-002). Tracking pixels and spacers are not content images. */

const PIXEL_HINT = /(pixel|spacer|track|beacon|\/open\.gif|blank\.gif|clear\.gif)/i;
const FILE_ALT = /^\S+\.(jpe?g|png|gif|webp|svg|bmp|tiff?)$/i;
const CAMERA_ALT = /^(IMG|DSC|image|photo|picture|screenshot)[-_ ]?\d+/i;
const GENERIC_ALT = /^(image|photo|picture|img|graphic)$/i;

function pixels(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const m = /^\s*(\d+)\s*(px)?\s*$/i.exec(value);
  return m ? Number(m[1]) : undefined;
}

export function isTrackingOrSpacer(img: ImageNode): boolean {
  const w = pixels(img.width);
  const h = pixels(img.height);
  if (w !== undefined && h !== undefined && w <= 3 && h <= 3) return true;
  if ((w !== undefined && w <= 2) || (h !== undefined && h <= 2)) return true;
  if (img.src?.value && PIXEL_HINT.test(img.src.value)) return true;
  const style = getAttr(img.tag, "style")?.value ?? "";
  return /display\s*:\s*none/i.test(style);
}

function stem(src: string): string {
  const file = (src.split(/[?#]/)[0] ?? "").split("/").pop() ?? "";
  return file.replace(/\.[A-Za-z0-9]+$/, "").toLowerCase();
}

export const imageChecks: Check = {
  name: "images",
  run(ctx) {
    const out: Proposal[] = [];
    for (const img of ctx.doc.images) {
      if (isTrackingOrSpacer(img)) continue;
      if (!img.alt) {
        out.push(
          propose(
            "IMG-001",
            { start: img.tag.start, end: img.tag.end },
            'This image has no alt text, so people using screen readers or with images blocked get nothing. Add a short description, or alt="" if it is purely decorative.',
            { evidence: { src: img.src?.value ?? null } },
          ),
        );
        continue;
      }
      const alt = (img.alt.value ?? "").trim();
      if (alt === "") continue; // intentionally empty: decorative
      const srcStem = img.src?.value ? stem(img.src.value) : "";
      const junk =
        FILE_ALT.test(alt) ||
        CAMERA_ALT.test(alt) ||
        GENERIC_ALT.test(alt) ||
        (srcStem !== "" && alt.toLowerCase() === srcStem);
      if (junk) {
        out.push(
          propose(
            "IMG-002",
            { start: img.alt.valueStart, end: img.alt.valueEnd },
            `The alt text "${alt}" looks like a file name or placeholder. Describe what the image shows instead.`,
            { evidence: { alt } },
          ),
        );
      }
    }
    return out;
  },
};
