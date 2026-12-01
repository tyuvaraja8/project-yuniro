import { Parser } from "htmlparser2";
import type { LinkResult } from "../schema/index.js";

export type Landing = NonNullable<LinkResult["landing"]>;

const EXCERPT_CHARS = 500;
const SOFT_404_WORDS = 20;
const SOFT_404_TEXT = /not found|404|page unavailable|no longer available/i;
const HIDDEN = new Set(["script", "style", "noscript", "template"]);

const collapse = (s: string): string => s.replace(/\s+/g, " ").trim();

/**
 * Title, first heading and a short visible-text excerpt of a landing page (SPEC section 9, step 5),
 * plus the mechanical soft-404 signs from Appendix C: the title or main heading says "not found"
 * (or similar), or the page has fewer than 20 visible words.
 */
export function captureLanding(html: string): Landing {
  let title = "";
  let h1 = "";
  let text = "";
  let hidden = 0;
  let inTitle = false;
  let inH1 = false;
  let h1Done = false;

  const parser = new Parser(
    {
      onopentag(name) {
        if (HIDDEN.has(name)) hidden++;
        if (name === "title" && title === "") inTitle = true;
        if (name === "h1" && !h1Done) inH1 = true;
      },
      onclosetag(name) {
        if (HIDDEN.has(name) && hidden > 0) hidden--;
        if (name === "title") inTitle = false;
        if (name === "h1" && inH1) {
          inH1 = false;
          h1Done = true;
        }
      },
      ontext(t) {
        if (inTitle) title += t;
        if (hidden > 0 || inTitle) return;
        if (inH1) h1 += t;
        text += ` ${t}`;
      },
    },
    { decodeEntities: true },
  );
  try {
    parser.write(html);
    parser.end();
  } catch {
    // a parse failure must never take the link check down; fall through with what we have
  }

  const visible = collapse(text);
  const words = visible === "" ? 0 : visible.split(" ").length;
  const t = collapse(title);
  const h = collapse(h1);
  const soft404 = SOFT_404_TEXT.test(t) || SOFT_404_TEXT.test(h) || words < SOFT_404_WORDS;
  return {
    ...(t !== "" ? { title: t } : {}),
    ...(h !== "" ? { h1: h } : {}),
    ...(visible !== "" ? { excerpt: visible.slice(0, EXCERPT_CHARS) } : {}),
    soft404,
  };
}
