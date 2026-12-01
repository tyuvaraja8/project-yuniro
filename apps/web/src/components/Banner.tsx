import type { Analysis } from "@yuniro/engine";

/**
 * The largest thing on the page. While the run is still going the verdict is provisional, so the
 * banner says "checking" and never shows a final GO.
 */
export function Banner({ analysis, finished }: { analysis: Analysis; finished: boolean }) {
  const open = analysis.findings.filter((f) => f.status === "open");
  const blockers = analysis.verdict.openBlockers.length;
  const warnings = open.filter((f) => f.severity === "warning").length;
  const go = analysis.verdict.result === "go";
  const detail = `${blockers} blocker${blockers === 1 ? "" : "s"} open, ${warnings} warning${warnings === 1 ? "" : "s"}`;

  if (!finished) {
    return (
      <div class="banner checking" role="status" aria-live="polite" data-verdict="checking">
        <span class="banner-word">CHECKING…</span>
        <span class="banner-detail">
          So far: {go ? "no blockers" : detail}. The verdict is not final yet.
        </span>
      </div>
    );
  }
  return (
    <div
      class={`banner ${go ? "go" : "no-go"}`}
      role="status"
      aria-live="polite"
      data-verdict={go ? "go" : "no-go"}
    >
      <span class="banner-word">{go ? "GO" : "NO-GO"}</span>
      <span class="banner-detail">{detail}</span>
    </div>
  );
}
