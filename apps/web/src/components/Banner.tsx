import type { Analysis } from "@yuniro/engine";

/**
 * The largest thing on the page. While the run is still going the verdict is provisional, so the
 * banner says "checking" and never shows a final GO. If a stage failed, the verdict may be missing
 * information, so the banner says so instead of presenting a plain GO. The blocker count is the
 * length of the server's own list of open blockers; the screens count nothing else.
 */
export function Banner({ analysis, finished }: { analysis: Analysis; finished: boolean }) {
  const blockers = analysis.verdict.openBlockers.length;
  const go = analysis.verdict.result === "go";
  const detail = `${blockers} blocker${blockers === 1 ? "" : "s"} open`;
  const failed = Object.entries(analysis.stages).filter(([, s]) => s.state === "failed");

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
  if (failed.length > 0) {
    return (
      <div class="banner checking" role="status" aria-live="polite" data-verdict="incomplete">
        <span class="banner-word">INCOMPLETE</span>
        <span class="banner-detail">
          A check stage failed ({failed.map(([n]) => n).join(", ")}), so this result may be missing
          information. {go ? "No blockers were found so far." : detail}.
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
