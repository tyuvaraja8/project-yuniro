import { describe, expect, it } from "vitest";
import type { Finding, LinkResult, RankingEntry, Verdict } from "../schema/index.js";
import { buildSummary, type SummaryInput } from "./summary.js";

const finding = (id: string, extra: Partial<Finding> = {}): Finding => ({
  id,
  ruleId: "LINK-003",
  category: "link",
  severity: "blocker",
  source: "rule",
  span: { start: 0, end: 1 },
  message: `Message ${id}.`,
  patchIds: [],
  status: "open",
  ...extra,
});

const link = (url: string, state: LinkResult["state"]): LinkResult => ({
  url,
  state,
  chain: [],
  domainChanged: false,
  httpsDowngrade: false,
});

const verdictOf = (ids: string[]): Verdict => ({
  result: ids.length > 0 ? "no-go" : "go",
  openBlockers: ids,
  byCategory: {},
});

const ranking = (ids: string[]): RankingEntry[] =>
  ids.map((findingId, i) => ({ findingId, rank: i + 1, reason: "r" }));

function input(blockers: string[], extra: Partial<SummaryInput> = {}): SummaryInput {
  return {
    verdict: verdictOf(blockers),
    findings: blockers.map((id) => finding(id)),
    ranking: ranking(blockers),
    links: [],
    overrides: [],
    notProvided: [],
    ...extra,
  };
}

describe("buildSummary", () => {
  it("says GO plainly when nothing blocks", () => {
    const s = buildSummary(input([]));
    expect(s.headline).toBe("No blockers remain, so this email can go.");
    expect(s.points.join(" ")).not.toMatch(/must be fixed/);
  });

  it("counts the warnings that are still open on a GO", () => {
    const s = buildSummary(
      input([], {
        findings: [finding("w1", { severity: "warning" }), finding("w2", { severity: "warning" })],
      }),
    );
    expect(s.headline).toBe("No blockers remain, so this email can go. 2 warnings are still open.");
  });

  it("uses singular and plural correctly", () => {
    expect(buildSummary(input(["a"])).headline).toBe(
      "1 blocker must be fixed or marked OK before this email can go.",
    );
    expect(buildSummary(input(["a", "b"])).headline).toBe(
      "2 blockers must be fixed or marked OK before this email can go.",
    );
    expect(
      buildSummary(input([], { findings: [finding("w", { severity: "warning" })] })).headline,
    ).toContain("1 warning is still open");
  });

  it("names the top blockers in the server's ranked order, not document order", () => {
    const f = [finding("a"), finding("b"), finding("c"), finding("d"), finding("e")];
    const s = buildSummary({
      ...input([]),
      verdict: verdictOf(["c", "a", "b", "d", "e"]),
      findings: f,
      ranking: ranking(["c", "a", "b", "d", "e"]),
    });
    expect(s.points[0]).toBe("Most important: Message c.");
    expect(s.points[1]).toBe("Next: Message a.");
    expect(s.points[2]).toBe("Then: Message b.");
    expect(s.points[3]).toBe("2 more blockers are listed below.");
  });

  it("does not mention a blocker that is marked OK or no longer applies", () => {
    const s = buildSummary({
      ...input([]),
      verdict: verdictOf(["a"]),
      findings: [
        finding("a"),
        finding("ok", { status: "overridden" }),
        finding("gone", { status: "resolved" }),
      ],
      ranking: ranking(["a"]),
      overrides: [{ findingId: "ok", note: "fine", at: "t" }],
    });
    const text = [s.headline, ...s.points].join("\n");
    expect(text).toContain("Message a.");
    expect(text).not.toContain("Message ok.");
    expect(text).not.toContain("Message gone.");
    expect(text).toContain("1 finding was marked OK by a person.");
  });

  it("reports link results, and says unverified links are not blockers", () => {
    const s = buildSummary(
      input([], {
        links: [
          link("https://a.example", "ok"),
          link("https://b.example", "broken"),
          link("https://c.example", "unverified"),
          link("https://d.example", "ok-redirect"),
        ],
      }),
    );
    expect(s.points).toContain(
      "Of 4 links checked: 1 broken and 1 could not be verified (not counted as blockers).",
    );
  });

  it("says plainly when no link was checked", () => {
    expect(buildSummary(input([])).points).toContain(
      "No link was checked (link checking is off or the email has no web links).",
    );
  });

  it("notes optional inputs that were not given, without making them a problem", () => {
    const s = buildSummary(input([], { notProvided: ["subject", "preheader"] }));
    expect(s.points).toContain(
      "No subject or preheader was given, so those checks were skipped. This does not block the email.",
    );
    expect(buildSummary(input([], { notProvided: ["subject"] })).points).toContain(
      "No subject was given, so that check was skipped. This does not block the email.",
    );
  });

  it("is deterministic and never mutates its input", () => {
    const i = input(["a", "b"], { links: [link("https://a.example", "ok")] });
    const copy = JSON.stringify(i);
    expect(buildSummary(i)).toEqual(buildSummary(i));
    expect(JSON.stringify(i)).toBe(copy);
  });

  it("uses only plain words (no rule ids, no jargon, no offsets)", () => {
    const s = buildSummary(input(["a", "b", "c", "d"]));
    const text = [s.headline, ...s.points].join(" ");
    expect(text).not.toMatch(/LINK-\d|TOK-\d|span|offset|patch/i);
  });
});

describe("buildSummary: before-you-send notes", () => {
  it("always ends with the same reminders, on GO and on NO-GO, and they never change the verdict", () => {
    const go = buildSummary(input([]));
    const nogo = buildSummary(input(["b1"]));
    expect(go.notes).toEqual(nogo.notes);
    expect(go.notes.join(" ")).toMatch(/<style>/);
    expect(go.notes.join(" ")).toMatch(/real browsers/);
    expect(go.notes.join(" ")).toMatch(/test to yourself/);
    expect(go.headline).toBe("No blockers remain, so this email can go.");
  });
});

describe("buildSummary: review fixes", () => {
  it("counts only rule warnings and names AI notes separately", () => {
    const s = buildSummary(
      input([], {
        findings: [
          finding("w", { severity: "warning" }),
          finding("n1", { severity: "warning", source: "llm", confidence: "low" }),
          finding("n2", { severity: "warning", source: "llm", confidence: "high" }),
        ],
      }),
    );
    expect(s.headline).toBe("No blockers remain, so this email can go. 1 warning is still open.");
    expect(s.points).toContain(
      "2 AI-suggested notes are listed below. They do not affect the verdict.",
    );
    expect(
      buildSummary(
        input([], {
          findings: [finding("n", { severity: "warning", source: "llm", confidence: "low" })],
        }),
      ).headline,
    ).toBe("No blockers remain, so this email can go.");
  });

  it("does not say all links checked out when some redirect somewhere else", () => {
    const s = buildSummary(
      input([], {
        links: [link("https://a.example", "ok"), link("https://b.example", "ok-redirect")],
      }),
    );
    expect(s.points).toContain("No link is broken (2 checked; 1 redirects to another place).");
    expect(buildSummary(input([], { links: [link("https://a.example", "ok")] })).points).toContain(
      "All 1 link checked out.",
    );
  });
});
