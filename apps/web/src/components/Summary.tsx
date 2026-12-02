import type { Analysis } from "@yuniro/engine";

/** The plain-English summary exactly as the server wrote it (a fixed template, no model). */
export function Summary({ analysis }: { analysis: Analysis }) {
  const { headline, points, notes } = analysis.summary;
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
