import { describe, expect, it } from "vitest";
import { analyzeForTest, withRule } from "./testing.js";

const subj = (n: number) => "a".repeat(n);
const run = (subject?: string, preheader?: string) =>
  analyzeForTest("<p>x</p>", {
    ...(subject !== undefined ? { subject } : {}),
    ...(preheader !== undefined ? { preheader } : {}),
  }).findings;

describe("SUBJ-001 / SUBJ-002: subject length", () => {
  it("passes 49 and exactly 50 characters", () => {
    for (const n of [49, 50]) {
      const f = run(subj(n));
      expect(withRule(f, "SUBJ-001"), String(n)).toEqual([]);
      expect(withRule(f, "SUBJ-002"), String(n)).toEqual([]);
    }
  });

  it("warns at 51 characters (SUBJ-001), no blocker", () => {
    const f = run(subj(51));
    expect(withRule(f, "SUBJ-001")).toHaveLength(1);
    expect(withRule(f, "SUBJ-001")[0]!.severity).toBe("warning");
    expect(withRule(f, "SUBJ-002")).toEqual([]);
  });

  it("warns at exactly 70 characters but does not block", () => {
    const f = run(subj(70));
    expect(withRule(f, "SUBJ-001")).toHaveLength(1);
    expect(withRule(f, "SUBJ-002")).toEqual([]);
  });

  it("blocks at 71 characters (SUBJ-002) and only the higher rule fires", () => {
    const f = run(subj(71));
    expect(withRule(f, "SUBJ-002")).toHaveLength(1);
    expect(withRule(f, "SUBJ-002")[0]!.severity).toBe("blocker");
    expect(withRule(f, "SUBJ-001")).toEqual([]);
  });

  it("counts characters, not UTF-16 units (an emoji counts once)", () => {
    expect(withRule(run("😀".repeat(50)), "SUBJ-001")).toEqual([]);
    expect(withRule(run("😀".repeat(51)), "SUBJ-001")).toHaveLength(1);
  });

  it("uses the brand's limits", () => {
    const f = analyzeForTest("<p>x</p>", {
      subject: subj(25),
      brand: { brand: "t", subject: { warnAt: 20, blockAt: 30 } },
    }).findings;
    expect(withRule(f, "SUBJ-001")).toHaveLength(1);
  });

  it("is 'not provided' when there is no subject: no findings at all", () => {
    const f = run(undefined);
    expect(f.filter((x) => x.ruleId.startsWith("SUBJ-"))).toEqual([]);
    expect(run("").filter((x) => x.ruleId.startsWith("SUBJ-"))).toEqual([]);
  });

  it("points at the subject field, not the HTML", () => {
    const f = withRule(run(subj(80)), "SUBJ-002")[0]!;
    expect(f.span).toEqual({ start: 0, end: 0 });
    expect(f.evidence).toMatchObject({ field: "subject", length: 80 });
  });
});

describe("SUBJ-003: subject style", () => {
  it("flags ALL CAPS (more than 60% of at least 8 letters)", () => {
    expect(withRule(run("HUGE SALE today"), "SUBJ-003")).toHaveLength(1);
    expect(withRule(run("HUGE SALE"), "SUBJ-003")).toHaveLength(1);
  });

  it("does not flag short or mixed-case subjects, or acronyms", () => {
    expect(withRule(run("SALE"), "SUBJ-003")).toEqual([]);
    expect(withRule(run("Your NASA order is ready"), "SUBJ-003")).toEqual([]);
    expect(withRule(run("New spring arrivals"), "SUBJ-003")).toEqual([]);
  });

  it("flags repeated punctuation", () => {
    for (const s of ["Big news!!", "Really??", "What?!", "Wow!!!"]) {
      expect(withRule(run(s), "SUBJ-003").length, s).toBeGreaterThan(0);
    }
    expect(withRule(run("Big news! Really? Yes."), "SUBJ-003")).toEqual([]);
  });

  it("flags a personalization token in the subject", () => {
    expect(withRule(run("Hi %%FirstName%%, a gift"), "SUBJ-003")).toHaveLength(1);
  });

  it("reports each style problem separately with a warning", () => {
    const f = withRule(run("HUGE SALE!!! %%FirstName%% SAVINGS"), "SUBJ-003");
    expect(f).toHaveLength(3);
    expect(new Set(f.map((x) => x.id)).size).toBe(3);
    expect(f.every((x) => x.severity === "warning")).toBe(true);
  });
});

describe("PRE-001: preheader", () => {
  it("warns when longer than 100 characters", () => {
    expect(withRule(run("Hello", subj(101)), "PRE-001")).toHaveLength(1);
    expect(withRule(run("Hello", subj(100)), "PRE-001")).toEqual([]);
  });

  it("warns when it repeats the subject", () => {
    const f = withRule(run("Spring sale starts now", "Spring sale starts now"), "PRE-001");
    expect(f).toHaveLength(1);
    expect(f[0]!.evidence).toMatchObject({ reason: "repeats-subject" });
  });

  it("warns when it only repeats the start of the subject, ignoring case and spacing", () => {
    expect(
      withRule(run("HUGE SALE!!! dont miss the savings", "huge  sale!!! dont miss"), "PRE-001"),
    ).toHaveLength(1);
  });

  it("warns when it starts by repeating most of the subject, even with a different ending", () => {
    const subject = "HUGE SALE!!! dont miss the biggest savings of the entire season";
    expect(
      withRule(run(subject, "HUGE SALE!!! dont miss the biggest savings, today only"), "PRE-001"),
    ).toHaveLength(1);
  });

  it("does not warn when the two only share a short opening", () => {
    expect(
      withRule(
        run("Spring sale starts now for everyone", "Spring arrivals have landed"),
        "PRE-001",
      ),
    ).toEqual([]);
  });

  it("passes a preheader that adds something new", () => {
    expect(
      withRule(run("Spring sale starts now", "Free shipping on orders over 50"), "PRE-001"),
    ).toEqual([]);
  });

  it("is 'not provided' when missing or blank: never a finding", () => {
    expect(withRule(run("Subject here"), "PRE-001")).toEqual([]);
    expect(withRule(run("Subject here", "   "), "PRE-001")).toEqual([]);
  });

  it("never produces a blocker", () => {
    const f = run("Same text here", "Same text here");
    const pre = f.filter((x) => x.ruleId === "PRE-001");
    expect(pre.length).toBeGreaterThan(0);
    expect(pre.every((x) => x.severity !== "blocker")).toBe(true);
  });
});
