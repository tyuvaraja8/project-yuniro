import { useState } from "preact/hooks";
import type { Analysis } from "@yuniro/engine";
import type { PatchView } from "../api.js";

const label = (p: PatchView): string => (p.origin === "llm" ? "AI-suggested" : "Rule fix");

/** The fix queue: one row per proposed change, with the exact before and after. */
export function ReviewQueue({
  analysis,
  patches,
  busy,
  onApply,
  onDismiss,
}: {
  analysis: Analysis;
  patches: readonly PatchView[];
  busy: boolean;
  onApply(ids: string[]): void;
  onDismiss(id: string): void;
}) {
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const proposed = patches.filter((p) => p.state === "proposed");
  const findingOf = (p: PatchView) => analysis.findings.find((f) => f.id === p.findingId);
  const toggle = (id: string): void =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const chosen = proposed.filter((p) => picked.has(p.id)).map((p) => p.id);
  const stale = patches.filter((p) => p.state === "stale").length;
  const dismissed = patches.filter((p) => p.state === "dismissed").length;

  return (
    <section aria-label="Review queue" class="queue">
      <h1>Review queue</h1>
      {proposed.length === 0 ? (
        <p class="empty">No fixes are waiting.</p>
      ) : (
        <>
          <div class="row-actions">
            <button
              type="button"
              disabled={busy || chosen.length === 0}
              onClick={() => onApply(chosen)}
            >
              Apply selection ({chosen.length})
            </button>
            <button
              type="button"
              class="secondary"
              disabled={busy}
              onClick={() => onApply(proposed.map((p) => p.id))}
            >
              Apply all ({proposed.length})
            </button>
          </div>
          <ul class="queue-list">
            {proposed.map((p) => (
              <li key={p.id} class="queue-row" data-patch={p.id}>
                <label class="pick">
                  <input
                    type="checkbox"
                    checked={picked.has(p.id)}
                    onClick={() => toggle(p.id)}
                    aria-label={`Select fix: ${p.reason}`}
                  />
                </label>
                <div class="queue-body">
                  <p class="message">{findingOf(p)?.message ?? p.reason}</p>
                  <p class="reason">
                    {p.reason} <span class={`badge risk-${p.risk}`}>{p.risk} risk</span>{" "}
                    <span class={`badge ${p.origin === "llm" ? "ai" : "rule"}`}>{label(p)}</span>
                  </p>
                  <pre class="before" aria-label="Before">
                    {p.preview.before || "(nothing)"}
                  </pre>
                  <pre class="after" aria-label="After">
                    {p.preview.after || "(removed)"}
                  </pre>
                  <div class="row-actions">
                    <button type="button" disabled={busy} onClick={() => onApply([p.id])}>
                      Apply
                    </button>
                    <button
                      type="button"
                      class="secondary"
                      disabled={busy}
                      onClick={() => onDismiss(p.id)}
                    >
                      Dismiss
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      {(stale > 0 || dismissed > 0) && (
        <p class="muted">
          {dismissed} dismissed, {stale} no longer applicable.
        </p>
      )}
    </section>
  );
}

/** What was changed, in the order it was applied, and the current HTML. Applied fixes are final. */
export function AppliedChanges({
  analysis,
  patches,
}: {
  analysis: Analysis;
  patches: readonly PatchView[];
}) {
  const byId = new Map(patches.map((p) => [p.id, p]));
  const applied = analysis.appliedOrder.flatMap((id) => {
    const p = byId.get(id);
    return p ? [p] : [];
  });
  return (
    <section aria-label="Applied changes" class="applied">
      <h1>Applied changes</h1>
      <p class="muted">Applied fixes are final. There is no undo.</p>
      {applied.length === 0 && analysis.inputChanges.length === 0 ? (
        <p class="empty">No fixes have been applied yet.</p>
      ) : (
        <>
          {analysis.inputChanges.length > 0 && (
            <div class="input-changes">
              <h2>Subject line and preheader</h2>
              <ol class="applied-list">
                {analysis.inputChanges.map((c, i) => (
                  <li key={`${c.at}-${i}`}>
                    <p class="message">
                      {i + 1}. {c.field === "preheader" ? "Preheader" : "Subject line"} changed.
                    </p>
                    <pre class="before" aria-label="Before">
                      {c.before || (c.field === "preheader" ? "(no preheader)" : "(no subject)")}
                    </pre>
                    <pre class="after" aria-label="After">
                      {c.after}
                    </pre>
                  </li>
                ))}
              </ol>
            </div>
          )}
          {applied.length > 0 && (
            <ol class="applied-list">
              {applied.map((p, i) => (
                <li key={p.id} data-patch={p.id}>
                  <p class="message">
                    {i + 1}. {p.reason}
                  </p>
                  <pre class="before" aria-label="Before">
                    {p.expected || "(nothing)"}
                  </pre>
                  <pre class="after" aria-label="After">
                    {p.replacement || "(removed)"}
                  </pre>
                </li>
              ))}
            </ol>
          )}
        </>
      )}
      <h2>Current HTML</h2>
      <pre class="source" tabIndex={0}>
        {analysis.currentHtml}
      </pre>
    </section>
  );
}
