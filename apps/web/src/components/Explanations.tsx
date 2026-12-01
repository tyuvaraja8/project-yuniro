import type { Analysis } from "@yuniro/engine";

/**
 * AI explanations of AMPscript (demo mode). The server already checked that each one points at a
 * real AMPscript block or call; this view checks again against the text it is showing, so a stale
 * position can never show the wrong code. Everything is rendered as plain text.
 */

const MAX_CODE_CHARS = 400;

const isAmpscript = (code: string): boolean =>
  code.length >= 6 &&
  ((code.startsWith("%%[") && code.endsWith("]%%")) ||
    (code.startsWith("%%=") && code.endsWith("=%%")));

export function Explanations({ analysis }: { analysis: Analysis }) {
  const shown = analysis.explanations
    .map((e) => ({ e, code: analysis.currentHtml.slice(e.span.start, e.span.end) }))
    .filter((x) => isAmpscript(x.code));
  if (shown.length === 0) return null;
  return (
    <section class="explanations" aria-label="What the AMPscript does">
      <h2>
        What the AMPscript does <span class="badge ai">AI-suggested</span>
      </h2>
      <p class="muted">
        Plain-English readings of the code in this email, written by a model. They can be wrong and
        do not change the verdict.
      </p>
      <ul>
        {shown.map(({ e, code }) => (
          <li key={e.id}>
            <pre class="code">
              {code.length > MAX_CODE_CHARS ? `${code.slice(0, MAX_CODE_CHARS)}…` : code}
            </pre>
            <p>{e.text}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
