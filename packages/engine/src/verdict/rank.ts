import { getAttr, type LinkNode, type ParsedDocument, type Tag } from "../parser/parse.js";
import type { Finding } from "../schema/index.js";

/**
 * Ranking by blast radius (SPEC section 11): issues on the primary CTA first, then tokens near the
 * top of the email, then by how many times the same issue occurs, then by position.
 */

export interface RankedBlocker {
  finding: Finding;
  /** 1-based position in the ranked list. */
  rank: number;
  /** Plain-English reason for the position. */
  reason: string;
}

/**
 * A token counts as "near the top" when it sits in one of the first visible text blocks of the
 * body (the page title and anything in <head> do not count).
 */
const NEAR_TOP_TEXT_BLOCKS = 8;

function styleMap(tag: Tag): Map<string, string> {
  const map = new Map<string, string>();
  for (const decl of (getAttr(tag, "style")?.value ?? "").split(";")) {
    const i = decl.indexOf(":");
    if (i > 0) map.set(decl.slice(0, i).trim().toLowerCase(), decl.slice(i + 1).trim());
  }
  return map;
}

function fontPx(tag: Tag): number {
  const m = /^([\d.]+)\s*(px|pt)$/i.exec(styleMap(tag).get("font-size") ?? "");
  if (!m) return 0;
  return Number(m[1]) * (m[2]?.toLowerCase() === "pt" ? 4 / 3 : 1);
}

function isButtonLike(doc: ParsedDocument, link: LinkNode): boolean {
  const style = styleMap(link.tag);
  const cls = getAttr(link.tag, "class")?.value ?? "";
  if (/\b(btn|button|cta)\b|btn-|button-|cta-/i.test(cls)) return true;
  if (style.has("background") || style.has("background-color") || style.has("border-radius"))
    return true;
  // bulletproof button: a table cell with a background whose only content is this link
  return doc.tags.some((t) => {
    if (t.name !== "td" || t.closeEnd === undefined) return false;
    if (t.start > link.start || t.closeEnd < link.end) return false;
    const s = styleMap(t);
    const bg = !!getAttr(t, "bgcolor")?.value || s.has("background") || s.has("background-color");
    if (!bg) return false;
    const text = doc.textBlocks
      .filter((b) => b.start >= t.end && b.end <= (t.closeStart ?? t.end))
      .map((b) => b.text)
      .join(" ");
    return text === link.text && link.text !== "";
  });
}

/** First button-like link, else the link with the largest font size, else the first web link. */
export function primaryCta(doc: ParsedDocument): LinkNode | null {
  const web = doc.links.filter((l) => /^https?:\/\//i.test((l.href.value ?? "").trim()));
  const button = web.find((l) => isButtonLike(doc, l));
  if (button) return button;
  let best: LinkNode | undefined;
  let bestSize = 0;
  for (const l of web) {
    const size = fontPx(l.tag);
    if (size > bestSize) {
      best = l;
      bestSize = size;
    }
  }
  return best ?? web[0] ?? null;
}

export function rankBlockers(findings: readonly Finding[], doc: ParsedDocument): RankedBlocker[] {
  const blockers = findings.filter(
    (f) => f.source === "rule" && f.severity === "blocker" && f.status !== "overridden",
  );
  const cta = primaryCta(doc);
  const bodyStart = doc.tags.find((t) => t.name === "body")?.end ?? 0;
  // the first few text blocks of the body (not the page title); looked at one by one and stopped
  // early, so a huge email does not cost a pass over every tag for every block
  const titles = doc.tags.filter((t) => t.name === "title" && t.closeStart !== undefined);
  const topBlocks: typeof doc.textBlocks = [];
  for (const b of doc.textBlocks) {
    if (topBlocks.length >= NEAR_TOP_TEXT_BLOCKS) break;
    if (b.start < bodyStart) continue;
    if (titles.some((t) => b.start >= t.end && b.end <= (t.closeStart as number))) continue;
    topBlocks.push(b);
  }
  const counts = new Map<string, number>();
  for (const f of blockers) counts.set(f.ruleId, (counts.get(f.ruleId) ?? 0) + 1);

  const tierOf = (f: Finding): number => {
    if (cta && f.span.start >= cta.start && f.span.end <= cta.end) return 0;
    if (
      f.ruleId.startsWith("TOK-") &&
      topBlocks.some((b) => f.span.start >= b.start && f.span.end <= b.end)
    )
      return 1;
    return 2;
  };

  const sorted = [...blockers].sort(
    (a, b) =>
      tierOf(a) - tierOf(b) ||
      (counts.get(b.ruleId) ?? 0) - (counts.get(a.ruleId) ?? 0) ||
      a.span.start - b.span.start ||
      a.ruleId.localeCompare(b.ruleId) ||
      a.id.localeCompare(b.id),
  );

  return sorted.map((finding, i) => {
    const tier = tierOf(finding);
    const n = counts.get(finding.ruleId) ?? 1;
    const reason =
      tier === 0
        ? "It affects the main button of the email."
        : tier === 1
          ? "It is a personalization problem near the top of the email."
          : n > 1
            ? `The same problem appears ${n} times.`
            : "Ranked by position in the email.";
    return { finding, rank: i + 1, reason };
  });
}
