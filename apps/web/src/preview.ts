import type { Finding } from "@yuniro/engine";

/**
 * Display aids only. Nothing here feeds back into the email text: the highlights are drawn over a
 * copy, and the preview document is a copy with outline attributes added.
 */

/** Findings worth drawing: open, and not just informational. */
export const flagged = (findings: readonly Finding[]): Finding[] =>
  findings.filter((f) => f.status === "open" && f.severity !== "info");

export interface Segment {
  text: string;
  /** Present for a highlighted stretch. */
  flag?: { findingId: string; severity: "blocker" | "warning" };
}

/** Split the current HTML into plain and highlighted stretches (overlapping spans are skipped). */
export function highlightSegments(html: string, findings: readonly Finding[]): Segment[] {
  const spans = flagged(findings)
    .filter((f) => f.span.end > f.span.start && f.span.end <= html.length)
    .sort((a, b) => a.span.start - b.span.start || b.span.end - a.span.end);
  const out: Segment[] = [];
  let pos = 0;
  for (const f of spans) {
    if (f.span.start < pos) continue;
    if (f.span.start > pos) out.push({ text: html.slice(pos, f.span.start) });
    out.push({
      text: html.slice(f.span.start, f.span.end),
      flag: { findingId: f.id, severity: f.severity === "blocker" ? "blocker" : "warning" },
    });
    pos = f.span.end;
  }
  if (pos < html.length) out.push({ text: html.slice(pos) });
  return out;
}

const PREVIEW_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; media-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'";

const PREVIEW_STYLE =
  "<style>[data-pf=blocker]{outline:3px solid #d1242f!important;outline-offset:2px}" +
  "[data-pf=warning]{outline:2px dashed #bf8700!important;outline-offset:2px}</style>";

/** Where an attribute can be added to the start tag that contains `pos`, or null. */
function tagInsertPoint(html: string, pos: number): number | null {
  const lt = html.lastIndexOf("<", pos);
  if (lt < 0) return null;
  const name = /^[a-zA-Z][a-zA-Z0-9:-]*/.exec(html.slice(lt + 1, lt + 40));
  if (!name) return null; // a closing tag, a comment or a bare "<"
  const gt = html.indexOf(">", lt);
  if (gt === -1 || gt < pos) return null; // the position is outside this tag
  return lt + 1 + name[0].length;
}

/**
 * The document shown in the sandboxed preview frame: the email with a policy that blocks every
 * remote load, and an outline on each element a blocker or warning points at.
 */
export function buildPreview(html: string, findings: readonly Finding[]): string {
  const marks = new Map<number, "blocker" | "warning">();
  for (const f of flagged(findings)) {
    const at = tagInsertPoint(html, f.span.start);
    if (at === null) continue;
    const severity = f.severity === "blocker" ? "blocker" : "warning";
    if (marks.get(at) !== "blocker") marks.set(at, severity);
  }
  let marked = html;
  for (const at of [...marks.keys()].sort((a, b) => b - a)) {
    marked = `${marked.slice(0, at)} data-pf="${marks.get(at)}"${marked.slice(at)}`;
  }
  // after the email's doctype, so the preview does not fall into quirks mode
  const doctype = /^\s*<!doctype[^>]*>/i.exec(marked)?.[0] ?? "";
  return (
    doctype +
    `<meta http-equiv="Content-Security-Policy" content="${PREVIEW_CSP}">` +
    PREVIEW_STYLE +
    marked.slice(doctype.length)
  );
}
