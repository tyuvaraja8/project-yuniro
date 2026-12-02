import { describe, expect, it } from "vitest";
import { runAdvisory, runExplainer, runRundown, type AdvisoryProvider } from "./advisory.js";
import { NotDemoSampleError } from "./demo.js";

const opts = { timeoutMs: 200 };

describe("runAdvisory: the demo gate", () => {
  it("reads 'not-demo-sample' (skipped, no findings) when the provider refuses the content", async () => {
    const refuse: AdvisoryProvider = {
      name: "hosted-demo",
      review: async () => {
        throw new NotDemoSampleError();
      },
    };
    const r = await runAdvisory(refuse, { html: "<p>x</p>" }, opts);
    expect(r).toMatchObject({ state: "skipped", findings: [], reason: "not-demo-sample" });
  });
});

describe("runExplainer: plain-English explanations of AMPscript", () => {
  const code = "%%[ SET @n = AttributeValue('FirstName') ]%%";
  const call = "%%=v(@n)=%%";
  const amp = `<p>Hello</p>${code}<p>${call}</p>`;
  const at = amp.indexOf(code);
  const inline = amp.indexOf(call);

  const explain = (raw: unknown, html = amp) => {
    const provider: AdvisoryProvider = {
      name: "stub",
      review: async () => [],
      explain: async () => raw,
    };
    return runExplainer(provider, { html }, opts);
  };
  const item = (start: number, end: number, text = "Looks up the first name.") => ({
    span: { start, end },
    text,
  });

  it("is skipped without a provider, or when the provider has no explainer", async () => {
    expect((await runExplainer(undefined, { html: amp }, opts)).reason).toBe("no-provider");
    const noExplain: AdvisoryProvider = { name: "stub", review: async () => [] };
    expect((await runExplainer(noExplain, { html: amp }, opts)).reason).toBe("no-provider");
  });

  it("keeps an explanation only when its span is exactly an AMPscript block or inline call", async () => {
    const r = await explain([
      item(at, at + code.length),
      item(inline, inline + call.length, "Prints the name."),
    ]);
    expect(r.state).toBe("done");
    expect(r.explanations).toHaveLength(2);
    expect(r.explanations[0]).toMatchObject({ source: "llm", span: { start: at } });
  });

  it("drops explanations that point at ordinary HTML, a partial block, or outside the text", async () => {
    const r = await explain([
      item(0, 12), // <p>Hello</p>
      item(at, at + 10), // half a block
      item(at + 1, at + code.length), // starts inside the opener
      item(5000, 5010),
      { span: { start: at, end: at + code.length }, text: "" },
      "nonsense",
    ]);
    expect(r.state).toBe("skipped");
    expect(r.reason).toBe("invalid-response");
    expect(r.explanations).toEqual([]);
    expect(r.dropped).toBe(6);
  });

  it("drops a repeat of the same span", async () => {
    const r = await explain([item(at, at + code.length), item(at, at + code.length, "Again.")]);
    expect(r.explanations).toHaveLength(1);
    expect(r.dropped).toBe(1);
  });

  it("caps the text length and never throws on a hostile answer", async () => {
    const long = await explain([item(at, at + code.length, "x".repeat(5000))]);
    expect(long.explanations[0]!.text.length).toBeLessThanOrEqual(600);
    const bomb = {
      get span(): never {
        throw new Error("boom");
      },
    };
    expect((await explain([bomb])).state).toBe("skipped");
    expect((await explain("not an array")).reason).toBe("invalid-response");
  });

  it("an empty answer is a legitimate 'nothing to explain'", async () => {
    expect(await explain([])).toMatchObject({ state: "done", explanations: [] });
  });

  it("is skipped on a timeout, and a gate refusal reads not-demo-sample", async () => {
    const slow: AdvisoryProvider = {
      name: "stub",
      review: async () => [],
      explain: () => new Promise(() => undefined),
    };
    expect((await runExplainer(slow, { html: amp }, { timeoutMs: 20 })).reason).toBe("timeout");
    const refuse: AdvisoryProvider = {
      name: "hosted-demo",
      review: async () => [],
      explain: async () => {
        throw new NotDemoSampleError();
      },
    };
    expect((await runExplainer(refuse, { html: amp }, opts)).reason).toBe("not-demo-sample");
  });
});

describe("runExplainer: one span, one AMPscript piece", () => {
  const a = "%%[ SET @a = 1 ]%%";
  const b = "%%[ SET @b = 2 ]%%";
  const html = `${a}<p>between</p>${b}`;
  const run = (start: number, end: number) =>
    runExplainer(
      {
        name: "stub",
        review: async () => [],
        explain: async () => [{ span: { start, end }, text: "x" }],
      },
      { html },
      { timeoutMs: 200 },
    );

  it("drops a span that runs from one block into another, including the HTML between", async () => {
    const r = await run(0, html.length);
    expect(r.explanations).toEqual([]);
    expect(r.dropped).toBe(1);
  });

  it("still keeps each single block", async () => {
    expect((await run(0, a.length)).explanations).toHaveLength(1);
    const at = html.indexOf(b);
    expect((await run(at, at + b.length)).explanations).toHaveLength(1);
  });
});

describe("a failed call reports the HTTP status, and nothing else about the error", () => {
  const failing = (err: unknown): AdvisoryProvider => ({
    name: "hosted-demo",
    review: async () => {
      throw err;
    },
    explain: async () => {
      throw err;
    },
  });
  const withStatus = (status: unknown) =>
    Object.assign(new Error("secret text sk-abc <p>email</p>"), { status });

  it("carries a numeric status through for the review and the explainer", async () => {
    const r = await runAdvisory(failing(withStatus(429)), { html: "<p>x</p>" }, opts);
    expect(r).toMatchObject({ state: "skipped", reason: "failed", status: 429 });
    const e = await runExplainer(failing(withStatus(404)), { html: "<p>x</p>" }, opts);
    expect(e).toMatchObject({ state: "skipped", reason: "failed", status: 404 });
  });

  it("ignores a status that is not a plain HTTP code, and never copies the error text", async () => {
    for (const bad of ["429", 99, 1000, 4.5, null, undefined, {}]) {
      const r = await runAdvisory(failing(withStatus(bad)), { html: "<p>x</p>" }, opts);
      expect(r.status, JSON.stringify(bad)).toBeUndefined();
      expect(JSON.stringify(r)).not.toContain("secret");
    }
    expect(
      (await runAdvisory(failing("just a string"), { html: "<p>x</p>" }, opts)).status,
    ).toBeUndefined();
  });
});

describe("runRundown: a short plain-English rundown of the findings", () => {
  const items = [
    {
      rule: "LINK-005",
      severity: "blocker",
      message: "Staging link.",
      text: "https://staging.example.com",
    },
  ];
  const verdict = { result: "no-go" as const, blockers: 1, warnings: 0 };
  const req = { html: "<p>x</p>" };
  const via = (raw: unknown) =>
    runRundown(
      { name: "stub", review: async () => [], rundown: async () => raw },
      req,
      items,
      verdict,
      opts,
    );

  it("is skipped without a provider or without the capability", async () => {
    expect((await runRundown(undefined, req, items, verdict, opts)).reason).toBe("no-provider");
    const none: AdvisoryProvider = { name: "stub", review: async () => [] };
    expect((await runRundown(none, req, items, verdict, opts)).reason).toBe("no-provider");
  });

  it("is skipped when there is nothing to describe, without calling the model", async () => {
    let called = false;
    const p: AdvisoryProvider = {
      name: "stub",
      review: async () => [],
      rundown: async () => {
        called = true;
        return ["x"];
      },
    };
    const r = await runRundown(p, req, [], { result: "go", blockers: 0, warnings: 0 }, opts);
    expect(r.state).toBe("skipped");
    expect(called).toBe(false);
  });

  it("takes the first non-empty string, trimmed, as the rundown", async () => {
    const r = await via(["  Fix the staging link first, then re-check.  ", "ignored"]);
    expect(r).toMatchObject({ state: "done", text: "Fix the staging link first, then re-check." });
  });

  it("caps its length, strips markup characters, and rejects anything that is not text", async () => {
    const long = await via(["x".repeat(3000)]);
    expect(long.text!.length).toBeLessThanOrEqual(700);
    const tagged = await via(["Fix <b>this</b> now <script>alert(1)</script>"]);
    expect(tagged.text).not.toMatch(/[<>]/);
    for (const bad of [[], [""], ["   "], [5], [{}], "text", null, undefined]) {
      const r = await via(bad);
      expect(r.state, JSON.stringify(bad)).toBe("skipped");
    }
  });

  it("is skipped on a timeout or failure, and a gate refusal reads not-demo-sample", async () => {
    const slow: AdvisoryProvider = {
      name: "stub",
      review: async () => [],
      rundown: () => new Promise(() => undefined),
    };
    expect((await runRundown(slow, req, items, verdict, { timeoutMs: 20 })).reason).toBe("timeout");
    const refuse: AdvisoryProvider = {
      name: "hosted-demo",
      review: async () => [],
      rundown: async () => {
        throw new NotDemoSampleError();
      },
    };
    expect((await runRundown(refuse, req, items, verdict, opts)).reason).toBe("not-demo-sample");
  });
});
