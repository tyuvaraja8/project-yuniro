import { useState } from "preact/hooks";
import type { Analysis, Finding } from "@yuniro/engine";
import type { PatchView } from "../api.js";

export interface Actions {
  busy: boolean;
  markOk(findingId: string, note: string): void;
  clearOk(findingId: string): void;
  apply(patchIds: string[]): void;
}

const proposedFor = (f: Finding, patches: readonly PatchView[]): PatchView[] =>
  patches.filter((p) => f.patchIds.includes(p.id) && p.state === "proposed");

function FindingRow({
  finding,
  rank,
  reason,
  patches,
  actions,
}: {
  finding: Finding;
  rank?: number;
  reason?: string;
  patches: readonly PatchView[];
  actions: Actions;
}) {
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const fixes = proposedFor(finding, patches);
  const ai = fixes.some((p) => p.origin === "llm");

  return (
    <li class={`finding ${finding.severity}`} data-finding={finding.id}>
      <div class="finding-head">
        {rank !== undefined && <span class="rank">#{rank}</span>}
        <span class={`badge ${finding.severity}`}>{finding.severity}</span>
        <code>{finding.ruleId}</code>
        {finding.source === "llm" && <span class="badge ai">AI-suggested</span>}
      </div>
      <p class="message">{finding.message}</p>
      {reason && <p class="reason">Why it is here: {reason}</p>}

      {fixes.length > 0 && (
        <details class="preview-fix" open={previewing || undefined}>
          <summary>Preview fix</summary>
          {fixes.map((p) => (
            <div key={p.id} class="edit">
              <p class="reason">
                {p.reason} <span class={`badge risk-${p.risk}`}>{p.risk} risk</span>
              </p>
              <pre class="before">{p.preview.before || "(nothing)"}</pre>
              <pre class="after">{p.preview.after || "(removed)"}</pre>
            </div>
          ))}
        </details>
      )}

      <div class="row-actions">
        {fixes.length > 0 && !previewing && (
          <button
            type="button"
            disabled={actions.busy}
            onClick={() => (ai ? setPreviewing(true) : actions.apply(fixes.map((p) => p.id)))}
          >
            {ai ? "Review AI fix" : "Fix"}
          </button>
        )}
        {previewing && (
          <button
            type="button"
            disabled={actions.busy}
            onClick={() => {
              setPreviewing(false);
              actions.apply(fixes.map((p) => p.id));
            }}
          >
            Apply AI-suggested fix
          </button>
        )}
        {fixes.length === 0 && finding.severity !== "info" && (
          <span class="muted">No automatic fix</span>
        )}
        {!asking && finding.source !== "llm" && (
          <button
            type="button"
            class="secondary"
            disabled={actions.busy}
            onClick={() => setAsking(true)}
          >
            Mark as OK
          </button>
        )}
      </div>

      {asking && (
        <form
          class="ok-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (note.trim() === "") return;
            actions.markOk(finding.id, note.trim());
            setAsking(false);
            setNote("");
          }}
        >
          <label>
            Why is this OK? (required)
            <textarea
              value={note}
              onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)}
              rows={2}
              required
            />
          </label>
          <button type="submit" disabled={actions.busy || note.trim() === ""}>
            Save note and mark OK
          </button>
          <button type="button" class="secondary" onClick={() => setAsking(false)}>
            Cancel
          </button>
        </form>
      )}
    </li>
  );
}

/** Open blockers, in the order the server ranked them. */
export function Blockers({
  analysis,
  patches,
  actions,
}: {
  analysis: Analysis;
  patches: readonly PatchView[];
  actions: Actions;
}) {
  const byId = new Map(analysis.findings.map((f) => [f.id, f]));
  const rows = analysis.ranking.flatMap((r) => {
    const f = byId.get(r.findingId);
    return f ? [{ f, r }] : [];
  });
  return (
    <section aria-label="Blockers" class="blockers">
      <h2>Blockers ({rows.length})</h2>
      {rows.length === 0 ? (
        <p class="empty">No blockers are open.</p>
      ) : (
        <ol class="finding-list">
          {rows.map(({ f, r }) => (
            <FindingRow
              key={f.id}
              finding={f}
              rank={r.rank}
              reason={r.reason}
              patches={patches}
              actions={actions}
            />
          ))}
        </ol>
      )}
    </section>
  );
}

/** Warnings and notes, collapsed; low-confidence findings sit behind "show more". */
export function Warnings({
  analysis,
  patches,
  actions,
}: {
  analysis: Analysis;
  patches: readonly PatchView[];
  actions: Actions;
}) {
  const [more, setMore] = useState(false);
  const warnings = analysis.findings.filter((f) => f.status === "open" && f.severity === "warning");
  const confident = warnings.filter((f) => f.confidence !== "low");
  const low = warnings.filter((f) => f.confidence === "low");
  const shown = more ? [...confident, ...low] : confident;
  return (
    <section aria-label="Warnings" class="warnings">
      <details open={warnings.length > 0 && warnings.length <= 6}>
        <summary>
          <h2>Warnings ({warnings.length})</h2>
        </summary>
        {warnings.length === 0 ? (
          <p class="empty">No warnings.</p>
        ) : (
          <ul class="finding-list">
            {shown.map((f) => (
              <FindingRow key={f.id} finding={f} patches={patches} actions={actions} />
            ))}
          </ul>
        )}
        {low.length > 0 && !more && (
          <button type="button" class="secondary" onClick={() => setMore(true)}>
            Show {low.length} more (low confidence)
          </button>
        )}
      </details>
    </section>
  );
}

/** Findings a person marked OK, with the note, and a way to take the mark back. */
export function MarkedOk({ analysis, actions }: { analysis: Analysis; actions: Actions }) {
  const rows = analysis.findings.filter((f) => f.status === "overridden");
  if (rows.length === 0) return null;
  const note = (id: string) => analysis.overrides.find((o) => o.findingId === id)?.note ?? "";
  return (
    <section aria-label="Marked OK" class="marked-ok">
      <h2>Marked OK ({rows.length})</h2>
      <ul class="finding-list">
        {rows.map((f) => (
          <li key={f.id} class="finding overridden" data-finding={f.id}>
            <div class="finding-head">
              <span class={`badge ${f.severity}`}>{f.severity}</span>
              <code>{f.ruleId}</code>
            </div>
            <p class="message">{f.message}</p>
            <p class="reason">Note: {note(f.id)}</p>
            <button
              type="button"
              class="secondary"
              disabled={actions.busy}
              onClick={() => actions.clearOk(f.id)}
            >
              Clear the OK mark
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Breakdown({ analysis }: { analysis: Analysis }) {
  const rows = Object.entries(analysis.verdict.byCategory);
  return (
    <section aria-label="By category" class="breakdown">
      <h2>By category</h2>
      {rows.length === 0 ? (
        <p class="empty">No category results yet.</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>Category</th>
              <th>Pass</th>
              <th>Warn</th>
              <th>Fail</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([cat, c]) => (
              <tr key={cat}>
                <td>{cat}</td>
                <td>{c.pass}</td>
                <td>{c.warn}</td>
                <td>{c.fail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
