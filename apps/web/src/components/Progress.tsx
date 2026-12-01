import type { Analysis, StageName } from "@yuniro/engine";
import type { Health } from "../api.js";

const ORDER: Array<[StageName, string]> = [
  ["parse", "Parse"],
  ["static", "Static checks"],
  ["links", "Link checks"],
  ["llm", "Advisory"],
  ["verdict", "Verdict"],
];

function describe(analysis: Analysis, name: StageName, health?: Health): string {
  const s = analysis.stages[name];
  switch (s.state) {
    case "pending":
      return "waiting";
    case "running":
      return s.progress ? `${s.progress.done} of ${s.progress.total}` : "running";
    case "done":
      return s.progress ? `done (${s.progress.total} links)` : "done";
    case "failed":
      return "failed";
    case "skipped":
      return name === "links" && health?.linkCheckMode === "off"
        ? "skipped (link checking is off)"
        : "skipped";
  }
}

export function Progress({ analysis, health }: { analysis: Analysis; health?: Health }) {
  const settled = ORDER.filter(([n]) =>
    ["done", "skipped", "failed"].includes(analysis.stages[n].state),
  ).length;
  return (
    <section aria-label="Progress" class="progress">
      <progress max={ORDER.length} value={settled} aria-label="Overall progress" />
      <ol>
        {ORDER.map(([name, label]) => (
          <li key={name} data-stage={name} data-state={analysis.stages[name].state}>
            <strong>{label}</strong> <span>{describe(analysis, name, health)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
