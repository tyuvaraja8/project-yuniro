import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  BrandConfigSchema,
  createStubProvider,
  type AdvisoryProvider,
  type LinkResult,
} from "@yuniro/engine";
import { createRecordedChecker } from "@yuniro/engine/network";
import { createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

/** AC-5: an absent, skipped or failing advisory stage still yields a complete deterministic report. */

const root = new URL("../../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
const brand = BrandConfigSchema.parse(JSON.parse(read("config/brands/example-brand.json")));
const html = read("fixtures/emails/broken-sample.html");
const subject = read("fixtures/emails/broken-sample.subject.txt").trim();
const preheader = read("fixtures/emails/broken-sample.preheader.txt").trim();
const recorded = JSON.parse(read("fixtures/emails/broken-sample.links.json")) as LinkResult[];
const req = { html, subject, preheader, profile: "sfmc" as const, llm: false };

async function run(advisory?: AdvisoryProvider, advisoryTimeoutMs = 200) {
  const logs: Record<string, unknown>[] = [];
  const service = createAnalysisService({
    storage: createMemoryStorage({ ttlMs: 60_000 }),
    checker: createRecordedChecker(recorded),
    brand,
    ...(advisory ? { advisory, advisoryTimeoutMs } : {}),
    log: (e) => logs.push(e),
  });
  const { id, done } = await service.create(req);
  await done;
  return {
    service,
    id,
    logs,
    analysis: await service.get(id),
    events: (await service.events(id, 0)).map((e) => e.event),
  };
}

const strip = (a: Awaited<ReturnType<typeof run>>["analysis"]) => ({
  verdict: a.verdict,
  ranking: a.ranking,
  summary: a.summary,
  findings: a.findings.filter((f) => f.source === "rule"),
});

describe("AC-5: the deterministic report does not depend on the advisory stage", () => {
  it("with no provider the stage is skipped and the report is complete", async () => {
    const { analysis, events } = await run();
    expect(analysis.stages.llm.state).toBe("skipped");
    expect(analysis.stages.verdict.state).toBe("done");
    expect(events.at(-1)?.type).toBe("complete");
  });

  it.each([
    [
      "throws",
      {
        name: "stub",
        review: async () => {
          throw new Error("secret-body <p>x</p>");
        },
      } as AdvisoryProvider,
    ],
    [
      "never answers",
      { name: "stub", review: () => new Promise(() => undefined) } as AdvisoryProvider,
    ],
    ["answers nonsense", createStubProvider({ not: "a list" })],
    ["answers a list of junk", createStubProvider([1, "two", null, { span: "x" }])],
  ])("a provider that %s leaves the report identical to having none", async (_name, provider) => {
    const baseline = await run();
    const failing = await run(provider);
    expect(failing.analysis.stages.llm.state).toBe("skipped");
    expect(failing.events.at(-1)?.type).toBe("complete");
    expect(strip(failing.analysis)).toEqual(strip(baseline.analysis));
    expect(JSON.stringify(failing.logs)).not.toContain("secret-body");
  });
});

describe("an advisory provider that answers", () => {
  const note = {
    ruleId: "LLM-BLANK-TOKEN",
    message: "The greeting may read oddly when the first name is blank.",
    span: { start: 0, end: 10 },
    confidence: "low",
  };

  it("adds llm findings (capped at warning, with confidence) and changes nothing deterministic", async () => {
    const baseline = await run();
    const r = await run(
      createStubProvider([
        note,
        { ...note, severity: "blocker", confidence: "high", span: { start: 11, end: 20 } },
      ]),
    );
    expect(r.analysis.stages.llm.state).toBe("done");
    const llm = r.analysis.findings.filter((f) => f.source === "llm");
    expect(llm).toHaveLength(2);
    for (const f of llm) {
      expect(f.severity).toBe("warning");
      expect(f.confidence).toBeDefined();
    }
    // the verdict, the ranking, the blockers and the summary's blocker line come from rules alone
    expect(r.analysis.verdict).toEqual(baseline.analysis.verdict);
    expect(r.analysis.ranking).toEqual(baseline.analysis.ranking);
    expect(r.analysis.summary.points.slice(0, 3)).toEqual(
      baseline.analysis.summary.points.slice(0, 3),
    );
  });

  it("keeps its findings when a person marks something OK, and drops them when a fix changes the text", async () => {
    const r = await run(createStubProvider([note]));
    const blocker = r.analysis.verdict.openBlockers[0] as string;
    await r.service.setOverride(r.id, blocker, "ok");
    expect((await r.service.get(r.id)).findings.filter((f) => f.source === "llm")).toHaveLength(1);
    const [first] = await r.service.listPatches(r.id, "proposed");
    await r.service.applyPatches(r.id, [first!.id]);
    const after = await r.service.get(r.id);
    expect(after.findings.filter((f) => f.source === "llm")).toHaveLength(0);
    expect(after.findings.every((f) => f.status !== "resolved" || f.source === "rule")).toBe(true);
  });

  it("logs counts only, never what the model said", async () => {
    const r = await run(createStubProvider([note]));
    const line = r.logs.find((l) => l.event === "advisory");
    expect(line).toMatchObject({ state: "done", count: 1, dropped: 0 });
    expect(JSON.stringify(r.logs)).not.toContain("greeting may read oddly");
  });
});

describe("review fixes", () => {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const note = {
    ruleId: "LLM-BLANK-TOKEN",
    message: "The greeting may read oddly when the first name is blank.",
    span: { start: 0, end: 10 },
    confidence: "low",
  };

  async function waitFor(cond: () => Promise<boolean>, ms = 3000): Promise<void> {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await cond()) return;
      await sleep(10);
    }
    throw new Error("timed out");
  }

  it("discards an answer whose text changed while the model was thinking", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const slow: AdvisoryProvider = {
      name: "stub",
      review: async () => {
        await gate;
        return [note];
      },
    };
    const service = createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createRecordedChecker(recorded),
      brand,
      advisory: slow,
      advisoryTimeoutMs: 5000,
    });
    const { id, done } = await service.create(req);
    await waitFor(async () => (await service.get(id)).stages.llm.state === "running");
    const [first] = await service.listPatches(id, "proposed");
    await service.applyPatches(id, [first!.id]); // the text moves on while the model is thinking
    release();
    await done;
    const a = await service.get(id);
    expect(a.findings.filter((f) => f.source === "llm")).toEqual([]);
    expect(a.stages.llm.state).toBe("skipped");
    expect(a.stages.verdict.state).toBe("done");
  });

  it("does not let a person mark an AI note OK (it never affects the verdict anyway)", async () => {
    const r = await run(createStubProvider([note]));
    const llm = r.analysis.findings.find((f) => f.source === "llm")!;
    await expect(r.service.setOverride(r.id, llm.id, "x")).rejects.toMatchObject({
      status: 400,
      body: { error: "invalid_input" },
    });
    expect((await r.service.get(r.id)).overrides).toEqual([]);
  });

  it("counts only rule warnings in the summary and mentions AI notes separately", async () => {
    const baseline = await run();
    const r = await run(createStubProvider([note, { ...note, span: { start: 11, end: 20 } }]));
    const without = (points: string[]) => points.filter((p) => !p.includes("AI-suggested"));
    expect(r.analysis.summary.headline).toBe(baseline.analysis.summary.headline);
    expect(without(r.analysis.summary.points)).toEqual(baseline.analysis.summary.points);
    expect(r.analysis.summary.points.join(" ")).toContain(
      "2 AI-suggested notes are listed below. They do not affect the verdict.",
    );
  });

  it("marks AI findings in the export", async () => {
    const r = await run(createStubProvider([note]));
    const page = await r.service.exportHtml(r.id);
    expect(page).toContain("AI-suggested");
    expect(page).toContain("LLM-BLANK-TOKEN");
  });

  it("says the check is still running, not '0 blockers', while the run is in progress", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const slowChecker = {
      mode: "recorded" as const,
      check: async (rs: Parameters<ReturnType<typeof createRecordedChecker>["check"]>[0]) => {
        await gate;
        return recorded.filter((l) => rs.some((q) => q.url === l.url));
      },
    };
    const service = createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: slowChecker,
      brand,
    });
    const { id, done } = await service.create(req);
    await waitFor(async () => (await service.get(id)).stages.links.state === "running");
    const mid = await service.get(id);
    expect(mid.summary.headline).toMatch(/still checking/i);
    expect(mid.summary.points).toEqual([]);
    release();
    await done;
    expect((await service.get(id)).summary.headline).toMatch(/blockers must be fixed/);
  });
});
