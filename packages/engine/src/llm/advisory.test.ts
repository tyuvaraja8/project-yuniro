import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { computeVerdict } from "../verdict/verdict.js";
import { createStubProvider, runAdvisory, type AdvisoryProvider } from "./advisory.js";

const html = "<html><body><p>Hi , your order ships soon.</p><p>Save 30% today.</p></body></html>";
const req = { html };
const good = {
  ruleId: "LLM-BLANK-TOKEN",
  message: "The greeting reads oddly when the name is blank.",
  span: { start: 15, end: 19 },
  confidence: "medium",
};

const opts = { timeoutMs: 200 };

describe("runAdvisory: no model", () => {
  it("is skipped when no provider is configured", async () => {
    const r = await runAdvisory(undefined, req, opts);
    expect(r).toMatchObject({ state: "skipped", findings: [], reason: "no-provider" });
  });
});

describe("runAdvisory: validating what a provider returns", () => {
  const ask = (raw: unknown) => runAdvisory(createStubProvider(raw), req, opts);

  it("turns a valid response into llm findings with confidence, never above warning", async () => {
    const r = await ask([good, { ...good, severity: "blocker", span: { start: 3, end: 6 } }]);
    expect(r.state).toBe("done");
    expect(r.findings).toHaveLength(2);
    for (const f of r.findings) {
      expect(f.source).toBe("llm");
      expect(f.confidence).toBe("medium");
      expect(f.severity).toBe("warning");
      expect(f.status).toBe("open");
      expect(f.patchIds).toEqual([]);
      expect(f.ruleId).toMatch(/^LLM-/);
    }
    expect(r.findings[0]!.span).toEqual({ start: 15, end: 19 });
  });

  it("drops a finding that does not point at an exact span of the HTML", async () => {
    const r = await ask([
      good,
      { ...good, span: { start: 5, end: 5 } },
      { ...good, span: { start: 9, end: 4 } },
      { ...good, span: { start: -1, end: 4 } },
      { ...good, span: { start: 0, end: html.length + 1 } },
      { ...good, span: { start: 1.5, end: 4 } },
    ]);
    expect(r.findings).toHaveLength(1);
    expect(r.dropped).toBe(5);
  });

  it("drops a finding with no confidence, an unknown confidence, no message or no span", async () => {
    const { confidence: _c, ...noConfidence } = good;
    void _c;
    const r = await ask([
      good,
      noConfidence,
      { ...good, confidence: "certain" },
      { ...good, message: "" },
      { message: "x", confidence: "low" },
    ]);
    expect(r.findings).toHaveLength(1);
    expect(r.dropped).toBe(4);
  });

  it("ignores suggested patches and any extra fields (fixes are deterministic only)", async () => {
    const r = await ask([
      { ...good, patch: { start: 15, end: 19, replacement: "friend" }, extra: 1 },
    ]);
    expect(r.findings[0]!.patchIds).toEqual([]);
    expect(JSON.stringify(r.findings[0])).not.toContain("friend");
  });

  it("keeps a rule id only if it looks like an LLM one, and trims very long messages", async () => {
    const r = await ask([
      { ...good, ruleId: "LINK-001" },
      { ...good, message: "x".repeat(2000) },
    ]);
    expect(r.findings[0]!.ruleId).toBe("LLM-NOTE");
    expect(r.findings[1]!.message.length).toBeLessThanOrEqual(500);
  });

  it("caps how many findings one response can add", async () => {
    const many = Array.from({ length: 500 }, (_, i) => ({
      ...good,
      span: { start: 3, end: 4 + (i % 10) },
    }));
    const r = await ask(many);
    expect(r.findings.length).toBeLessThanOrEqual(50);
  });

  it("gives the same ids for the same response (stable, deterministic)", async () => {
    const a = await ask([good]);
    const b = await ask([good]);
    expect(a.findings.map((f) => f.id)).toEqual(b.findings.map((f) => f.id));
    const c = await ask([{ ...good, message: "A different observation." }]);
    expect(c.findings[0]!.id).not.toBe(a.findings[0]!.id);
  });

  it("reads an empty list as 'no concerns', but a list where nothing is usable as a failed call", async () => {
    expect(await ask([])).toMatchObject({ state: "done", findings: [], dropped: 0 });
    expect(await ask([1, null, { span: "x" }])).toMatchObject({
      state: "skipped",
      reason: "invalid-response",
      dropped: 3,
    });
  });

  it("treats a response that is not a list as a failed call", async () => {
    for (const raw of [null, "oops", { findings: [] }, 42]) {
      const r = await ask(raw);
      expect(r, JSON.stringify(raw)).toMatchObject({
        state: "skipped",
        findings: [],
        reason: "invalid-response",
      });
    }
  });
});

describe("runAdvisory: a failing provider never breaks anything (AC-5)", () => {
  it("a provider that throws gives a skipped stage, not an error", async () => {
    const provider: AdvisoryProvider = {
      name: "stub",
      review: async () => {
        throw new Error("model crashed while reading <p>private</p>");
      },
    };
    const r = await runAdvisory(provider, req, opts);
    expect(r).toMatchObject({ state: "skipped", findings: [], reason: "failed" });
    expect(JSON.stringify(r)).not.toContain("private"); // the error text is never carried along
  });

  it("a provider that never answers is cut off at the timeout, and told to stop", async () => {
    let aborted = false;
    const provider: AdvisoryProvider = {
      name: "stub",
      review: (_r, o) =>
        new Promise((_res, rej) => {
          o.signal.addEventListener("abort", () => {
            aborted = true;
            rej(new Error("aborted"));
          });
        }),
    };
    const started = Date.now();
    const r = await runAdvisory(provider, req, { timeoutMs: 50 });
    expect(r).toMatchObject({ state: "skipped", reason: "timeout" });
    expect(Date.now() - started).toBeLessThan(1000);
    expect(aborted).toBe(true);
  });

  it("a provider that throws synchronously is handled the same way", async () => {
    const provider: AdvisoryProvider = {
      name: "stub",
      review: () => {
        throw new Error("sync");
      },
    };
    expect((await runAdvisory(provider, req, opts)).state).toBe("skipped");
  });
});

describe("advisory findings never touch the verdict", () => {
  it("leaves the deterministic verdict, blockers and ranking exactly as they were", async () => {
    const base = analyze({ html: '<html><body><p>Hi</p><a href="">Shop</a></body></html>' });
    const llm = (
      await runAdvisory(
        createStubProvider([{ ...good, span: { start: 3, end: 6 } }]),
        { html: base.currentHtml },
        opts,
      )
    ).findings;
    expect(llm).toHaveLength(1);
    const withLlm = computeVerdict([...base.findings, ...llm], [], {
      notProvided: base.notProvided,
    });
    expect(withLlm).toEqual(computeVerdict(base.findings, [], { notProvided: base.notProvided }));
  });
});

describe("runAdvisory: hostile answers", () => {
  it("never throws, even when the answer's own getters throw", async () => {
    const hostile = [
      {
        get message(): string {
          throw new Error("boom");
        },
        span: { start: 1, end: 3 },
        confidence: "low",
      },
    ];
    const r = await runAdvisory(
      createStubProvider(hostile),
      { html: "<p>hello</p>" },
      { timeoutMs: 100 },
    );
    expect(r.state).toBe("skipped");
    const proxy = new Proxy([], {
      get() {
        throw new Error("trap");
      },
    });
    const r2 = await runAdvisory(
      createStubProvider(proxy),
      { html: "<p>hello</p>" },
      { timeoutMs: 100 },
    );
    expect(r2.state).toBe("skipped");
  });
});
