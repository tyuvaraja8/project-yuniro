import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyze } from "./analyze.js";
import { BrandConfigSchema } from "./config/brand.js";
import { applyPatches } from "./patch/engine.js";
import { LinkResultSchema, type Finding } from "./schema/index.js";

const emails = new URL("../../../fixtures/emails/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, emails), "utf8");
const brand = BrandConfigSchema.parse(
  JSON.parse(
    readFileSync(new URL("../../../config/brands/example-brand.json", import.meta.url), "utf8"),
  ),
);

interface Expected {
  verdict: "go" | "no-go";
  findings: Array<{ ruleId: string; severity: string; spanText: string }>;
  notFlagged?: Array<{ spanText: string; ruleIds: string[] }>;
}

function load(name: string) {
  const html = read(`${name}.html`);
  const optional = (f: string) => {
    try {
      return read(f).replace(/\r?\n$/, "");
    } catch {
      return undefined;
    }
  };
  const subject = optional(`${name}.subject.txt`);
  const preheader = optional(`${name}.preheader.txt`);
  const links = (JSON.parse(read(`${name}.links.json`)) as unknown[]).map((l) =>
    LinkResultSchema.parse(l),
  );
  const expected = JSON.parse(read(`${name}.expected.json`)) as Expected;
  return { html, subject, preheader, links, expected };
}

const run = (f: ReturnType<typeof load>) =>
  analyze({
    html: f.html,
    brand,
    links: f.links,
    ...(f.subject !== undefined ? { subject: f.subject } : {}),
    ...(f.preheader !== undefined ? { preheader: f.preheader } : {}),
  });

function occurrences(haystack: string, needle: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (let i = haystack.indexOf(needle); i !== -1; i = haystack.indexOf(needle, i + 1))
    out.push([i, i + needle.length]);
  return out;
}

/** Does the finding point at (overlap) any occurrence of `text`? Field findings match on evidence. */
function pointsAt(html: string, f: Finding, text: string): boolean {
  const field = typeof f.evidence?.field === "string";
  if (field || f.evidence?.reason === "missing") {
    const ev = typeof f.evidence?.text === "string" ? f.evidence.text : "";
    return field ? ev.includes(text) : true;
  }
  // the span must sit inside an occurrence of the text, or contain it without being a much
  // larger region (a whole table or a neighbouring link must not satisfy the expectation)
  return occurrences(html, text).some(
    ([os, oe]) =>
      (f.span.start >= os && f.span.end <= oe) ||
      (f.span.start <= os && f.span.end >= oe && f.span.end - f.span.start <= oe - os + 400),
  );
}

describe("broken sample (AC-1, AC-3)", () => {
  const fx = load("broken-sample");
  const report = run(fx);

  it("is NO-GO", () => {
    expect(report.verdict.result).toBe("no-go");
    expect(fx.expected.verdict).toBe("no-go");
  });

  it("produces every defect the independent expected-findings file lists, with the right severity", () => {
    const missing: string[] = [];
    for (const want of fx.expected.findings) {
      const hit = report.findings.find(
        (f) =>
          f.ruleId === want.ruleId &&
          f.severity === want.severity &&
          pointsAt(fx.html, f, want.spanText),
      );
      if (!hit) missing.push(`${want.ruleId} ${want.severity} @ ${want.spanText}`);
    }
    expect(missing).toEqual([]);
  });

  it("does not flag any of the negative controls (no false positives)", () => {
    const wrong: string[] = [];
    for (const nf of fx.expected.notFlagged ?? []) {
      for (const f of report.findings) {
        if (
          nf.ruleIds.includes(f.ruleId) &&
          pointsAt(fx.html, f, nf.spanText) &&
          f.evidence?.reason !== "missing"
        )
          wrong.push(`${f.ruleId} on ${nf.spanText}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it("ranks the primary CTA link failure first and the unfilled first-name token second", () => {
    const top = report.ranked
      .slice(0, 2)
      .map((r) => [r.finding.ruleId, fx.html.slice(r.finding.span.start, r.finding.span.end)]);
    expect(top[0]![0]).toBe("LINK-001");
    expect(top[0]![1]).toContain("example.com/spring-sale");
    expect(top[1]![0]).toBe("TOK-001");
  });

  it("only raises blockers from the catalog's blocker rules (a subset check)", () => {
    const ids = new Set(report.ranked.map((r) => r.finding.ruleId));
    for (const id of ids) {
      expect([
        "LINK-001",
        "LINK-003",
        "LINK-005",
        "LINK-009",
        "TOK-001",
        "TOK-002",
        "CMP-001",
        "IMG-001",
        "SUBJ-002",
      ]).toContain(id);
    }
  });

  it("treats the bot-protected and tokenized links as unverified, never blockers (AC-6)", () => {
    const html = fx.html;
    for (const f of report.findings.filter(
      (x) => x.severity === "blocker" && x.ruleId.startsWith("LINK-"),
    )) {
      const text = html.slice(f.span.start, f.span.end);
      expect(text).not.toContain("members-only");
      expect(text).not.toContain("ProductID");
    }
    // and they ARE reported, as unverified info, so the test cannot pass by emitting nothing
    for (const needle of ["members-only", "ProductID"]) {
      const hit = report.findings.find(
        (f) =>
          f.ruleId === "LINK-012" &&
          f.severity === "info" &&
          html.slice(f.span.start, f.span.end).includes(needle),
      );
      expect(hit, needle).toBeDefined();
    }
  });

  it("is deterministic: the same input and link results give an identical report (AC-3)", () => {
    expect(run(fx)).toEqual(report);
    expect(JSON.stringify(run(fx))).toBe(JSON.stringify(report));
  });

  it("with subject and preheader omitted they are not provided and never block (N10)", () => {
    const r = analyze({ html: fx.html, brand, links: fx.links });
    expect(r.notProvided).toEqual(["subject", "preheader"]);
    expect(
      r.findings.filter((f) => f.ruleId.startsWith("SUBJ-") || f.ruleId === "PRE-001"),
    ).toEqual([]);
  });

  it("every finding span stays inside the html and every patch matches the original text", () => {
    for (const f of report.findings) {
      expect(f.span.end).toBeLessThanOrEqual(fx.html.length);
      expect(f.span.start).toBeLessThanOrEqual(f.span.end);
    }
    for (const p of report.patches) expect(fx.html.slice(p.start, p.end)).toBe(p.expected);
  });

  it("applying every proposed fix leaves AMPscript, system strings and Outlook blocks byte-identical (AC-4)", () => {
    const applied = applyPatches(
      report.state,
      report.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);

    // independent golden: splice every patch by hand, highest offset first
    let golden = fx.html;
    for (const p of [...report.patches].sort((x, y) => y.start - x.start)) {
      golden = golden.slice(0, p.start) + p.replacement + golden.slice(p.end);
    }
    expect(applied.state.current).toBe(golden);

    // protected text occurs exactly as often after the fixes as before
    const protectedText = [
      ...fx.html.matchAll(
        /%%\[[\s\S]*?\]%%|%%=[\s\S]*?=%%|%%view_email_url%%|<!--\[if mso\]>[\s\S]*?<!\[endif\]-->/g,
      ),
    ].map((m) => m[0]);
    expect(protectedText.length).toBeGreaterThan(3);
    for (const t of new Set(protectedText)) {
      expect(golden.split(t).length - 1, t).toBe(fx.html.split(t).length - 1);
    }

    const after = analyze(
      { html: fx.html, brand, links: fx.links, subject: fx.subject!, preheader: fx.preheader! },
      { state: applied.state, previousFindings: report.findings },
    );
    // blockers that no fix addresses survive the re-run (a fix elsewhere must not clear them)
    const left = new Set(
      after.findings.filter((f) => f.severity === "blocker").map((f) => f.ruleId),
    );
    for (const id of [
      "LINK-009",
      "LINK-003",
      "LINK-005",
      "TOK-002",
      "CMP-001",
      "IMG-001",
      "SUBJ-002",
    ]) {
      expect(left.has(id), id).toBe(true);
    }
    expect(after.verdict.result).toBe("no-go");
    expect(after.resolved.length).toBeGreaterThan(0);
  });

  it("marking a blocker OK flips the verdict live once none remain (AC-7)", () => {
    const overrides = report.ranked.map((r) => ({
      findingId: r.finding.id,
      note: "approved",
      at: "2026-12-01T00:00:00Z",
    }));
    const r = analyze(
      { html: fx.html, brand, links: fx.links, subject: fx.subject!, preheader: fx.preheader! },
      { overrides },
    );
    expect(r.verdict.result).toBe("go");
    expect(r.verdict.openBlockers).toEqual([]);
  });
});

describe("clean emails: zero blockers and zero warnings (AC-9, local corpus)", () => {
  // every clean-*.html in fixtures/emails joins the corpus, so a new clean email is checked at once
  const names = readdirSync(new URL("../../../fixtures/emails/", import.meta.url))
    .filter((f) => /^clean-.*\.html$/.test(f))
    .map((f) => f.replace(/\.html$/, ""));
  it("has at least six clean emails", () => expect(names.length).toBeGreaterThanOrEqual(6));
  for (const name of names) {
    it(name, () => {
      const fx = load(name);
      const r = run(fx);
      const noisy = r.findings
        .filter((f) => f.severity !== "info")
        .map(
          (f) =>
            `${f.ruleId} ${f.severity}: ${fx.html.slice(f.span.start, f.span.end).slice(0, 60)}`,
        );
      expect(noisy).toEqual([]);
      expect(r.verdict.result).toBe("go");
      expect(fx.expected.verdict).toBe("go");
      expect(r.patches).toEqual([]);
    });
  }
});
