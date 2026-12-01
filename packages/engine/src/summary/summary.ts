import type {
  Finding,
  LinkResult,
  Override,
  RankingEntry,
  Summary,
  Verdict,
} from "../schema/index.js";

/**
 * The plain-English summary at the top of a report: a fixed template over the deterministic
 * findings, with no model (SPEC section 10). Same input, same words.
 */

export interface SummaryInput {
  verdict: Verdict;
  findings: readonly Finding[];
  /** Open blockers in ranked order (the server's own ranking). */
  ranking: readonly RankingEntry[];
  links: readonly LinkResult[];
  overrides: readonly Override[];
  notProvided: ReadonlyArray<"subject" | "preheader">;
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export function buildSummary(input: SummaryInput): Summary {
  const byId = new Map(input.findings.map((f) => [f.id, f]));
  const blockers = input.ranking
    .map((r) => byId.get(r.findingId))
    .filter((f): f is Finding => f !== undefined && f.status === "open");
  const open = input.findings.filter((f) => f.status === "open");
  const warnings = open.filter((f) => f.severity === "warning" && f.source === "rule").length;
  const aiNotes = open.filter((f) => f.source === "llm").length;

  const nBlockers = input.verdict.openBlockers.length;
  const headline =
    input.verdict.result === "go"
      ? `No blockers remain, so this email can go.${
          warnings > 0 ? ` ${plural(warnings, "warning is", "warnings are")} still open.` : ""
        }`
      : `${plural(nBlockers, "blocker", "blockers")} must be fixed or marked OK before this email can go.`;

  const points: string[] = [];

  const lead = ["Most important:", "Next:", "Then:"];
  blockers.slice(0, 3).forEach((f, i) => points.push(`${lead[i]} ${f.message}`));
  if (nBlockers > 3) {
    points.push(`${plural(nBlockers - 3, "more blocker is", "more blockers are")} listed below.`);
  }

  if (input.verdict.result === "no-go" && warnings > 0) {
    points.push(`${plural(warnings, "warning is", "warnings are")} also open.`);
  }

  if (aiNotes > 0) {
    points.push(
      `${plural(aiNotes, "AI-suggested note is", "AI-suggested notes are")} listed below. They do not affect the verdict.`,
    );
  }

  if (input.links.length === 0) {
    points.push("No link was checked (link checking is off or the email has no web links).");
  } else {
    const broken = input.links.filter((l) => l.state === "broken").length;
    const unverified = input.links.filter((l) => l.state === "unverified").length;
    const parts: string[] = [];
    if (broken > 0) parts.push(`${broken} broken`);
    if (unverified > 0) parts.push(`${unverified} could not be verified`);
    const redirected = input.links.filter((l) => l.state === "ok-redirect").length;
    if (parts.length > 0) {
      points.push(
        `Of ${plural(input.links.length, "link", "links")} checked: ${parts.join(" and ")}${
          unverified > 0 ? " (not counted as blockers)" : ""
        }.`,
      );
    } else if (redirected > 0) {
      points.push(
        `No link is broken (${input.links.length} checked; ${redirected} ${redirected === 1 ? "redirects" : "redirect"} to another place).`,
      );
    } else {
      points.push(`All ${plural(input.links.length, "link", "links")} checked out.`);
    }
  }

  const marked = input.findings.filter((f) => f.status === "overridden").length;
  if (marked > 0) {
    points.push(`${plural(marked, "finding was", "findings were")} marked OK by a person.`);
  }

  if (input.notProvided.length === 2) {
    points.push(
      "No subject or preheader was given, so those checks were skipped. This does not block the email.",
    );
  } else if (input.notProvided.length === 1) {
    points.push(
      `No ${input.notProvided[0]} was given, so that check was skipped. This does not block the email.`,
    );
  }

  return { headline, points };
}
