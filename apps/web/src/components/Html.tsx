import type { Analysis } from "@yuniro/engine";
import { buildPreview, highlightSegments } from "../preview.js";

/** The current HTML with each open blocker and warning highlighted at its position. */
export function HtmlView({ analysis }: { analysis: Analysis }) {
  const segments = highlightSegments(analysis.currentHtml, analysis.findings);
  return (
    <section aria-label="Email HTML" class="html-view">
      <h2>HTML</h2>
      <pre class="source" tabIndex={0}>
        {segments.map((s, i) =>
          s.flag ? (
            <mark key={i} class={`hl ${s.flag.severity}`} data-finding={s.flag.findingId}>
              {s.text}
            </mark>
          ) : (
            s.text
          ),
        )}
      </pre>
    </section>
  );
}

/**
 * A rendering of the email in a frame with no scripts and no same-origin access. The page's own
 * policy (and the one added to the document) blocks every remote load, so a remote image or
 * tracking pixel can never fire. Elements a finding points at are outlined.
 */
export function Preview({ analysis }: { analysis: Analysis }) {
  return (
    <section aria-label="Rendered preview" class="preview">
      <h2>Preview</h2>
      <p class="muted">Remote images are blocked here. Outlined elements have findings.</p>
      <iframe
        title="Rendered email preview"
        sandbox=""
        referrerpolicy="no-referrer"
        srcdoc={buildPreview(analysis.currentHtml, analysis.findings)}
      />
    </section>
  );
}
