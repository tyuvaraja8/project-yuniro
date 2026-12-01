import { describe, expect, it } from "vitest";
import {
  AnalysisSchema,
  ApplyPatchesRequestSchema,
  CreateAnalysisRequestSchema,
  FindingSchema,
  LinkResultSchema,
  MAX_HTML_BYTES,
  OverrideRequestSchema,
  PatchSchema,
  StreamEventSchema,
} from "./index.js";

const finding = {
  id: "f1",
  ruleId: "LINK-001",
  category: "link",
  severity: "blocker",
  source: "rule",
  span: { start: 0, end: 5 },
  message: "This link is missing www.",
  patchIds: [],
  status: "open",
};

const patch = {
  id: "p1",
  findingId: "f1",
  start: 0,
  end: 5,
  expected: "hello",
  replacement: "world",
  reason: "Because.",
  risk: "low",
  origin: "rule",
  state: "proposed",
};

describe("FindingSchema", () => {
  it("accepts a rule finding without confidence", () => {
    expect(FindingSchema.safeParse(finding).success).toBe(true);
  });
  it("rejects a rule finding that carries confidence", () => {
    expect(FindingSchema.safeParse({ ...finding, confidence: "high" }).success).toBe(false);
  });
  it("requires confidence on llm findings", () => {
    const llm = { ...finding, source: "llm", severity: "warning" };
    expect(FindingSchema.safeParse(llm).success).toBe(false);
    expect(FindingSchema.safeParse({ ...llm, confidence: "medium" }).success).toBe(true);
  });
  it("caps llm findings at warning", () => {
    const llm = { ...finding, source: "llm", confidence: "high" };
    expect(FindingSchema.safeParse(llm).success).toBe(false);
  });
  it("rejects an inverted or negative span", () => {
    expect(FindingSchema.safeParse({ ...finding, span: { start: 5, end: 2 } }).success).toBe(false);
    expect(FindingSchema.safeParse({ ...finding, span: { start: -1, end: 2 } }).success).toBe(
      false,
    );
  });
  it("rejects unknown severity values", () => {
    expect(FindingSchema.safeParse({ ...finding, severity: "review" }).success).toBe(false);
  });
});

describe("PatchSchema", () => {
  it("accepts a valid patch and rejects an inverted range", () => {
    expect(PatchSchema.safeParse(patch).success).toBe(true);
    expect(PatchSchema.safeParse({ ...patch, start: 9, end: 1 }).success).toBe(false);
  });
  it("only allows the four lifecycle states (no undo state)", () => {
    expect(PatchSchema.safeParse({ ...patch, state: "undone" }).success).toBe(false);
    for (const s of ["proposed", "applied", "dismissed", "stale"]) {
      expect(PatchSchema.safeParse({ ...patch, state: s }).success).toBe(true);
    }
  });
});

describe("LinkResultSchema", () => {
  it("accepts the four link states and rejects others", () => {
    const base = {
      url: "https://www.example.com",
      chain: [],
      domainChanged: false,
      httpsDowngrade: false,
    };
    for (const s of ["ok", "ok-redirect", "broken", "unverified"]) {
      expect(LinkResultSchema.safeParse({ ...base, state: s }).success).toBe(true);
    }
    expect(LinkResultSchema.safeParse({ ...base, state: "unreachable" }).success).toBe(false);
  });
});

describe("request schemas", () => {
  it("defaults profile to sfmc and llm to false", () => {
    const r = CreateAnalysisRequestSchema.parse({ html: "<p>hi</p>" });
    expect(r.profile).toBe("sfmc");
    expect(r.llm).toBe(false);
  });
  it("rejects missing html and html over 2 MB", () => {
    expect(CreateAnalysisRequestSchema.safeParse({}).success).toBe(false);
    expect(CreateAnalysisRequestSchema.safeParse({ html: "" }).success).toBe(false);
    const big = "a".repeat(MAX_HTML_BYTES + 1);
    expect(CreateAnalysisRequestSchema.safeParse({ html: big }).success).toBe(false);
  });
  it("counts bytes, not characters, for the size limit", () => {
    const multi = "é".repeat(MAX_HTML_BYTES / 2 + 1); // 2 bytes each
    expect(CreateAnalysisRequestSchema.safeParse({ html: multi }).success).toBe(false);
  });
  it("requires a non-blank override note", () => {
    expect(OverrideRequestSchema.safeParse({ note: "" }).success).toBe(false);
    expect(OverrideRequestSchema.safeParse({ note: "   " }).success).toBe(false);
    expect(OverrideRequestSchema.safeParse({ note: "Approved by legal" }).success).toBe(true);
  });
  it("requires at least one patch id to apply", () => {
    expect(ApplyPatchesRequestSchema.safeParse({ patchIds: [] }).success).toBe(false);
    expect(ApplyPatchesRequestSchema.safeParse({ patchIds: ["p1"] }).success).toBe(true);
  });
});

describe("AnalysisSchema and events", () => {
  const stage = { state: "done" };
  const analysis = {
    id: "a1",
    createdAt: "2026-12-01T00:00:00.000Z",
    input: { html: "<p>x</p>", profile: "sfmc", llmEnabled: false },
    stages: {
      parse: stage,
      static: stage,
      links: stage,
      llm: { state: "skipped" },
      verdict: stage,
    },
    findings: [finding],
    links: [],
    patches: [patch],
    overrides: [],
    verdict: {
      result: "no-go",
      openBlockers: ["f1"],
      byCategory: { link: { pass: 0, warn: 0, fail: 1 } },
    },
    currentHtml: "<p>x</p>",
  };
  it("round-trips a full analysis", () => {
    expect(AnalysisSchema.safeParse(analysis).success).toBe(true);
  });
  it("rejects an analysis with a bad nested finding", () => {
    const bad = { ...analysis, findings: [{ ...finding, severity: "nope" }] };
    expect(AnalysisSchema.safeParse(bad).success).toBe(false);
  });
  it("validates stream events by type", () => {
    expect(
      StreamEventSchema.safeParse({ type: "stage", data: { name: "parse", state: "running" } })
        .success,
    ).toBe(true);
    expect(StreamEventSchema.safeParse({ type: "complete", data: { elapsedMs: 12 } }).success).toBe(
      true,
    );
    expect(
      StreamEventSchema.safeParse({ type: "stage", data: { name: "bogus", state: "running" } })
        .success,
    ).toBe(false);
    expect(StreamEventSchema.safeParse({ type: "unknown", data: {} }).success).toBe(false);
  });
});
