import { describe, expect, it } from "vitest";
import { analyze, type AnalyzeInput } from "./analyze.js";
import { BrandConfigSchema } from "./config/brand.js";
import { applyPatches, createPatchState, currentToOriginal } from "./patch/engine.js";
import { parse } from "./parser/parse.js";
import { sfmcProfile } from "./profiles/sfmc.js";
import type { Finding, LinkResult } from "./schema/index.js";
import { addOverride } from "./verdict/overrides.js";
import { computeVerdict } from "./verdict/verdict.js";
import { rankBlockers } from "./verdict/rank.js";

const brand = BrandConfigSchema.parse({
  brand: "t",
  ownDomains: ["example.com"],
  utm: {
    required: ["utm_source", "utm_medium", "utm_campaign"],
    campaignPattern: "^[a-z0-9_]+$",
    allowlist: [],
  },
  tokenSampleValues: { pid: "123" },
});
const FOOT =
  '<p style="font-size:16px">100 Sample Street, Examplecity, EX 12345 <a href="%%unsub_center_url%%">Unsubscribe</a></p>';
const shell = (body: string) =>
  `<html lang="en"><body><table role="presentation"><tr><td style="font-size:16px">${body}</td></tr></table>${FOOT}</body></html>`;
const a = (href: string, text = "Shop the collection") => `<a href="${href}">${text}</a>`;
const res = (url: string, extra: Partial<LinkResult> = {}): LinkResult => ({
  url,
  state: "ok",
  status: 200,
  chain: [],
  domainChanged: false,
  httpsDowngrade: false,
  ...extra,
});
const U = "utm_source=email&utm_medium=newsletter&utm_campaign=spring";
const input = (
  html: string,
  links: LinkResult[] = [],
  extra: Partial<AnalyzeInput> = {},
): AnalyzeInput => ({
  html,
  brand,
  links,
  ...extra,
});
const ids = (fs: readonly Finding[], rule: string) => fs.filter((f) => f.ruleId === rule);

describe("review fix 1: an unrelated fix must not clear a link blocker", () => {
  const gone = "https://www.example.com/gone";
  const html = shell(a(`https://www.example.com/ok?${U}`) + a(gone));
  const links = [
    res(`https://www.example.com/ok?${U}`),
    res(gone, { state: "broken", status: 404 }),
  ];

  it("keeps LINK-009 and NO-GO after the UTM fix on the same link is applied", () => {
    const first = analyze(input(html, links));
    expect(ids(first.findings, "LINK-009")).toHaveLength(1);
    const utmPatches = first.patches.filter(
      (p) => first.findings.find((f) => f.id === p.findingId)?.ruleId === "UTM-001",
    );
    expect(utmPatches.length).toBeGreaterThan(0);

    const applied = applyPatches(
      first.state,
      utmPatches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    const second = analyze(input(html, links), {
      state: applied.state,
      previousFindings: first.findings,
    });
    expect(second.currentHtml).toContain(`${gone}?${U}`);
    expect(ids(second.findings, "LINK-009")).toHaveLength(1);
    expect(second.verdict.result).toBe("no-go");
    expect(second.resolved.map((f) => f.ruleId)).not.toContain("LINK-009");
  });

  it("keeps an apex LINK-001 blocker after an unrelated fix on that link", () => {
    const apex = "https://example.net/sale";
    const h = shell(a(`https://www.example.com/ok?${U}`) + a(apex));
    const l = [res(`https://www.example.com/ok?${U}`), res(apex, { state: "broken", status: 404 })];
    const first = analyze(
      input(h, l, { brand: { ...brand, utm: { required: [], allowlist: [] } } }),
    );
    expect(ids(first.findings, "LINK-001")).toHaveLength(1);
    // trim-style unrelated edit: add a trailing query via a manual patch on the link
    const start = h.indexOf(apex) + apex.length;
    const patch = {
      id: "manual",
      findingId: "x",
      start,
      end: start,
      expected: "",
      replacement: "?ref=1",
      reason: "r",
      risk: "low" as const,
      origin: "rule" as const,
      state: "proposed" as const,
    };
    const st = applyPatches({ ...first.state, patches: [...first.state.patches, patch] }, [
      "manual",
    ]).state;
    const second = analyze(
      input(h, l, { brand: { ...brand, utm: { required: [], allowlist: [] } } }),
      { state: st, previousFindings: first.findings },
    );
    expect(ids(second.findings, "LINK-001")).toHaveLength(1);
    expect(second.verdict.result).toBe("no-go");
  });

  it("does not carry the old result over when the fix changes the host (the www fix)", () => {
    const apex = "https://example.net/sale";
    const h = shell(a(apex));
    const l = [res(apex, { state: "broken", status: 404, wwwHostResolves: true })];
    const b = { ...brand, utm: { required: [], allowlist: [] } };
    const first = analyze(input(h, l, { brand: b }));
    const www = first.patches.filter((p) => p.replacement === "www.");
    expect(www).toHaveLength(1);
    const applied = applyPatches(first.state, [www[0]!.id]);
    const second = analyze(input(h, l, { brand: b }), {
      state: applied.state,
      previousFindings: first.findings,
    });
    expect(second.currentHtml).toContain("https://www.example.net/sale");
    expect(ids(second.findings, "LINK-009")).toEqual([]); // the apex 404 says nothing about the www page
    expect(ids(second.findings, "LINK-001")).toEqual([]);
  });

  it("keeps an override attached to a finding when a fix lands inside its span", () => {
    const h = shell(a("  https://www.example.com/gone "));
    const l = [res(gone, { state: "broken", status: 404 })];
    const b = { ...brand, utm: { required: [], allowlist: [] } };
    const first = analyze(input(h, l, { brand: b }));
    const f = ids(first.findings, "LINK-009")[0]!;
    const overrides = addOverride([], f.id, "Page is being rebuilt", "2026-12-01T00:00:00Z");
    const trim = first.patches.filter(
      (p) => first.findings.find((x) => x.id === p.findingId)?.ruleId === "LINK-006",
    );
    expect(trim.length).toBeGreaterThan(0);
    const applied = applyPatches(
      first.state,
      trim.map((p) => p.id),
    );
    const second = analyze(input(h, l, { brand: b }), {
      state: applied.state,
      overrides,
      previousFindings: first.findings,
    });
    const same = ids(second.findings, "LINK-009")[0];
    expect(same?.id).toBe(f.id);
    expect(same?.status).toBe("overridden");
    expect(second.verdict.result).toBe("go");
  });
});

describe("currentToOriginal edge semantics for deletions", () => {
  it("maps a span start past a deleted region and a span end to before it", () => {
    const original = "ab  cd  ef";
    const mk = (id: string, s: number, e: number) => ({
      id,
      findingId: "f",
      start: s,
      end: e,
      expected: original.slice(s, e),
      replacement: "",
      reason: "r",
      risk: "low" as const,
      origin: "rule" as const,
      state: "proposed" as const,
    });
    const st = applyPatches(createPatchState(original, [], [mk("p1", 2, 4), mk("p2", 6, 8)]), [
      "p1",
      "p2",
    ]).state;
    expect(st.current).toBe("abcdef");
    expect(currentToOriginal(st, 2, "start")).toBe(4); // "cd" starts after the deleted spaces
    expect(currentToOriginal(st, 4, "end")).toBe(6); // "cd" ends before the next deleted spaces
    expect(currentToOriginal(st, 2, "end")).toBe(2);
  });
});

describe("review fix 2: staging labels only on subdomains", () => {
  const f = (href: string) => ids(analyze(input(shell(a(href)))).findings, "LINK-005");
  it("does not flag real domains whose name or TLD looks like a staging word", () => {
    for (const h of [
      "https://www.brandco.dev/x",
      "https://dev.to/x",
      "https://www.qa.com/x",
      "https://www.test.com/x",
      "https://www.stage.io/x",
    ]) {
      expect(f(h), h).toEqual([]);
    }
  });
  it("still flags staging-style subdomains", () => {
    for (const h of [
      "https://dev.example.com/x",
      "https://qa.mail.example.com/x",
      "https://stage.example.com/x",
      "https://www.staging-example.com/x",
      "https://test.example.co.uk/x",
    ]) {
      expect(f(h), h).toHaveLength(1);
    }
  });
});

describe("review fix 3: a tokenized link is never a blocker, including LINK-001", () => {
  it("caps LINK-001 at warning when the result came from a sample value", () => {
    const raw = "https://example.net/p/%%pid%%";
    const r = analyze(
      input(shell(a(raw)), [res("https://example.net/p/123", { state: "broken", status: 404 })]),
    );
    const f = ids(r.findings, "LINK-001");
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
    expect(
      r.findings.filter((x) => x.severity === "blocker" && x.ruleId.startsWith("LINK-")),
    ).toEqual([]);
  });
});

describe("review fix 4: entity-encoded query strings and result keys", () => {
  it("reads &amp; separators in UTM rules", () => {
    const ok = shell(
      a(
        "https://www.example.com/a?x=1&amp;utm_source=email&amp;utm_medium=newsletter&amp;utm_campaign=spring",
      ),
    );
    expect(ids(analyze(input(ok)).findings, "UTM-001")).toEqual([]);
    const missing = shell(a("https://www.example.com/a?x=1&amp;utm_source=email"));
    const r = analyze(input(missing));
    expect(ids(r.findings, "UTM-001")[0]!.evidence?.missing).toEqual([
      "utm_medium",
      "utm_campaign",
    ]);
  });

  it("inserts &amp; when the href already uses it", () => {
    const html = shell(
      a(`https://www.example.com/a?${U.replace(/&/g, "&amp;")}`) +
        a("https://www.example.com/b?x=1&amp;utm_source=email"),
    );
    const r = analyze(input(html));
    const applied = applyPatches(
      r.state,
      r.patches.map((p) => p.id),
    );
    expect(applied.state.current).toContain(
      "b?x=1&amp;utm_source=email&amp;utm_medium=newsletter&amp;utm_campaign=spring",
    );
  });

  it("finds a link result keyed by the decoded URL for an &amp; href", () => {
    const html = shell(a("https://www.example.com/a?x=1&amp;y=2"));
    const r = analyze(
      input(html, [res("https://www.example.com/a?x=1&y=2", { state: "broken", status: 404 })], {
        brand: { ...brand, utm: { required: [], allowlist: [] } },
      }),
    );
    expect(ids(r.findings, "LINK-009")).toHaveLength(1);
  });
});

describe("review fix 5: UTM-002 and UTM-003 never contradict each other", () => {
  it("applying every fix leaves all links with one lowercase value", () => {
    const mk = (c: string) =>
      a(
        `https://www.example.com/${c}?utm_source=email&utm_medium=newsletter&utm_campaign=${c === "z" ? "spring" : "Spring"}`,
      );
    const html = shell(mk("x") + mk("y") + mk("z"));
    const r = analyze(input(html));
    const applied = applyPatches(
      r.state,
      r.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    const values = [...applied.state.current.matchAll(/utm_campaign=([A-Za-z_]+)/g)].map(
      (m) => m[1],
    );
    expect(new Set(values).size).toBe(1);
    expect(values[0]).toBe("spring");
  });

  it("still reports a case-only difference as UTM-002 and UTM-003", () => {
    const html = shell(
      a(`https://www.example.com/a?${U}`) +
        a(`https://www.example.com/b?${U}`) +
        a("https://www.example.com/c?utm_source=email&utm_medium=newsletter&utm_campaign=Spring"),
    );
    const r = analyze(input(html));
    expect(ids(r.findings, "UTM-002")).toHaveLength(1);
    expect(ids(r.findings, "UTM-003")).toHaveLength(1);
  });
});

describe("review fix 6: not-provided inputs are not counted as passing", () => {
  it("leaves subject and preheader out of the category counts when they were not provided", () => {
    const without = analyze(input(shell("<p>x</p>")));
    expect(without.verdict.byCategory.subject).toBeUndefined();
    expect(without.verdict.byCategory.preheader).toBeUndefined();
    const withBoth = analyze(
      input(shell("<p>x</p>"), [], { subject: "Hello", preheader: "World wide" }),
    );
    expect(withBoth.verdict.byCategory.subject).toEqual({ pass: 3, warn: 0, fail: 0 });
    expect(withBoth.verdict.byCategory.preheader).toEqual({ pass: 1, warn: 0, fail: 0 });
  });

  it("computeVerdict accepts the list of inputs that were not provided", () => {
    expect(computeVerdict([], [], { notProvided: ["subject"] }).byCategory.subject).toBeUndefined();
    expect(computeVerdict([], []).byCategory.subject).toEqual({ pass: 3, warn: 0, fail: 0 });
  });
});

describe("review fix 7: link fix and ranking robustness", () => {
  it("LINK-010 keeps the pasted query string and stays off the whitespace range", () => {
    const url =
      "https://www.example.com/r?utm_source=email&utm_medium=newsletter&utm_campaign=spring";
    const final = "https://www.example.com/final";
    const chain = ["1", "2", "3", "4", "5", "6"].map((n) => `https://www.example.com/${n}`);
    const h = shell(a(` ${url} `));
    const r = analyze(input(h, [res(url, { state: "ok-redirect", resolvedUrl: final, chain })]));
    const applied = applyPatches(
      r.state,
      r.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    expect(applied.state.current).toContain(
      `<a href="${final}?utm_source=email&utm_medium=newsletter&utm_campaign=spring">`,
    );
  });

  it("ignores an empty bgcolor when picking the primary CTA", () => {
    const html =
      '<table><tr><td bgcolor=""><a href="https://www.example.com/logo">Brand</a></td></tr></table><a href="https://www.example.com/buy" class="btn">Buy now</a>';
    const doc = parse(html, sfmcProfile);
    const f: Finding = {
      id: "1",
      ruleId: "LINK-001",
      category: "link",
      severity: "blocker",
      source: "rule",
      span: { start: html.indexOf("buy"), end: html.indexOf("buy") + 3 },
      message: "m",
      patchIds: [],
      status: "open",
    };
    expect(rankBlockers([f], doc)[0]!.reason).toMatch(/main button/i);
  });

  it("does not count the page title as near the top when there is no body tag", () => {
    const html =
      "<title>%%FirstName%% news</title>" +
      "<p>filler one</p>".repeat(10) +
      "<p>Hi %%FirstName%%</p>";
    const doc = parse(html, sfmcProfile);
    const titleTok: Finding = {
      id: "1",
      ruleId: "TOK-001",
      category: "token",
      severity: "blocker",
      source: "rule",
      span: { start: html.indexOf("%%"), end: html.indexOf("%%") + 13 },
      message: "m",
      patchIds: [],
      status: "open",
    };
    expect(rankBlockers([titleTok], doc)[0]!.reason).not.toMatch(/near the top/i);
  });
});
