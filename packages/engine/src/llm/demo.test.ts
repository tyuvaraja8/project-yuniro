import { describe, expect, it } from "vitest";
import {
  buildExplainMessages,
  buildRundownMessages,
  buildReviewMessages,
  createDemoGate,
  locateQuote,
  NotDemoSampleError,
  parseModelJson,
} from "./demo.js";

const sample = {
  html: "<p>Hello %%FirstName%%</p>%%[ SET @x = 1 ]%%",
  subject: "Hi there",
  preheader: "A preview",
};

describe("the demo gate: only the shipped synthetic samples may reach a hosted model", () => {
  const gate = createDemoGate([sample]);

  it("allows the exact content of a sample", () => {
    expect(gate.allows({ ...sample })).toBe(true);
    expect(gate.size).toBe(1);
  });

  it("treats a missing subject or preheader as empty, the way the sample was loaded", () => {
    const g = createDemoGate([{ html: "<p>x</p>" }]);
    expect(g.allows({ html: "<p>x</p>" })).toBe(true);
    expect(g.allows({ html: "<p>x</p>", subject: "" })).toBe(true);
    expect(g.allows({ html: "<p>x</p>", subject: "s" })).toBe(false);
  });

  it("refuses anything that differs by even one character, in any of the three parts", () => {
    expect(gate.allows({ ...sample, html: sample.html + " " })).toBe(false);
    expect(gate.allows({ ...sample, html: sample.html.replace("Hello", "Hullo") })).toBe(false);
    expect(gate.allows({ ...sample, subject: "Hi there!" })).toBe(false);
    expect(gate.allows({ ...sample, preheader: "" })).toBe(false);
    expect(gate.allows({ html: "<p>real subscriber email</p>" })).toBe(false);
  });

  it("does not let the parts be shuffled into a match", () => {
    const a = createDemoGate([{ html: "ab", subject: "c" }]);
    expect(a.allows({ html: "a", subject: "bc" })).toBe(false);
    expect(a.allows({ html: "abc" })).toBe(false);
  });

  it("an empty gate allows nothing", () => {
    expect(createDemoGate([]).allows(sample)).toBe(false);
  });

  it("assert throws a plain error that carries no email text", () => {
    const attempt = () => gate.assert({ html: "<p>SECRET-CONTENT</p>" });
    expect(attempt).toThrow(NotDemoSampleError);
    try {
      attempt();
    } catch (e) {
      expect(String((e as Error).message)).not.toContain("SECRET");
    }
    expect(() => gate.assert({ ...sample })).not.toThrow();
  });
});

describe("locateQuote: the engine, not the model, finds the exact span", () => {
  const html = "<p>Hello</p><p>Hello</p>%%[ SET @a = 1 ]%%";
  it("finds the first exact occurrence", () => {
    expect(locateQuote(html, "<p>Hello</p>")).toEqual({ start: 0, end: 12 });
  });
  it("returns null for a quote that is not in the HTML, empty, or paraphrased", () => {
    expect(locateQuote(html, "")).toBeNull();
    expect(locateQuote(html, "<p>hello</p>")).toBeNull();
    expect(locateQuote(html, "SET @b = 2")).toBeNull();
    expect(locateQuote(html, 42 as unknown as string)).toBeNull();
  });
});

describe("parseModelJson", () => {
  it("reads a bare array, a fenced array and an array inside prose", () => {
    expect(parseModelJson('[{"a":1}]')).toEqual([{ a: 1 }]);
    expect(parseModelJson('```json\n[{"a":1}]\n```')).toEqual([{ a: 1 }]);
    expect(parseModelJson('Here you go:\n[{"a":1}]\nHope that helps')).toEqual([{ a: 1 }]);
  });
  it("returns undefined for anything that is not an array", () => {
    expect(parseModelJson("no json here")).toBeUndefined();
    expect(parseModelJson('{"a":1}')).toBeUndefined();
    expect(parseModelJson("")).toBeUndefined();
    expect(parseModelJson(undefined)).toBeUndefined();
  });
});

describe("prompts", () => {
  it("the review prompt carries the content, asks for exact quotes, and marks it as data", () => {
    const m = buildReviewMessages(sample);
    const text = m.map((x) => x.content).join("\n");
    expect(text).toContain(sample.html);
    expect(text).toContain("Hi there");
    expect(text).toMatch(/exact/i);
    expect(text).toMatch(/JSON/);
    expect(m[0]?.role).toBe("system");
  });
  it("the explain prompt names AMPscript and asks for plain English", () => {
    const text = buildExplainMessages(sample)
      .map((x) => x.content)
      .join("\n");
    expect(text).toMatch(/AMPscript/);
    expect(text).toMatch(/plain English/i);
  });
  it("caps what it sends", () => {
    const big = { html: "x".repeat(200_000) };
    const text = buildReviewMessages(big)
      .map((x) => x.content)
      .join("");
    expect(text.length).toBeLessThan(60_000);
  });
});

describe("the rundown prompt: only the findings, never the email", () => {
  const items = [
    {
      rule: "LINK-005",
      severity: "blocker",
      message: "This link points to a staging address.",
      text: "https://staging.example.com/p",
    },
    {
      rule: "A11Y-005",
      severity: "warning",
      message: "This text is 12px.",
      text: "font-size:12px",
    },
  ];
  const join = (m: Array<{ content: string }>): string => m.map((x) => x.content).join(" ");

  it("carries the verdict and each finding, and says to invent nothing", () => {
    const text = join(buildRundownMessages(items, { result: "no-go", blockers: 1, warnings: 1 }));
    expect(text).toMatch(/no-go|NO-GO/);
    expect(text).toContain("LINK-005");
    expect(text).toContain("staging address");
    expect(text).toMatch(/do not (invent|add)/i);
    expect(text).toMatch(/JSON array/);
  });

  it("is small: even thirty long findings stay well under six thousand characters", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      rule: `R-${i}`,
      severity: "warning",
      message: "m".repeat(400),
      text: "t".repeat(400),
    }));
    expect(
      join(buildRundownMessages(many, { result: "no-go", blockers: 0, warnings: 30 })).length,
    ).toBeLessThan(6000);
  });

  it("never includes more than the cut-down text of each finding", () => {
    const long = [{ rule: "X-1", severity: "info", message: "m", text: "a".repeat(5000) }];
    expect(
      join(buildRundownMessages(long, { result: "go", blockers: 0, warnings: 0 })),
    ).not.toContain("a".repeat(200));
  });
});
