import type { Analysis } from "@yuniro/engine";

/** The plain-English summary exactly as the server wrote it (a fixed template, no model). */
export function Summary({ analysis }: { analysis: Analysis }) {
  const { headline, points, notes } = analysis.summary;
  const rundown = analysis.rundown;
  if (headline === "") return null;
  return (
    <section aria-label="Summary" class="summary">
      <p class="headline">{headline}</p>
      {points.length > 0 && (
        <ul>
          {points.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      {rundown && (
        <div class="rundown">
          <p>
            <span class="badge ai">AI-suggested</span> {rundown.text}
          </p>
          <p class="muted">
            A plain-English reading of the findings above. It is not part of the verdict.
          </p>
        </div>
      )}
      {notes.length > 0 && (
        <details class="send-notes">
          <summary>Before you send</summary>
          <ul>
            {notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
