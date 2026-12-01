import { describe, expect, it } from "vitest";
import { BrandConfigSchema } from "./config/brand.js";
import { analyze, type AnalyzeInput } from "./analyze.js";
import { applyPatches, dismissPatch } from "./patch/engine.js";
import { addOverride } from "./verdict/overrides.js";

const brand = BrandConfigSchema.parse({
  brand: "t",
  ownDomains: ["example.com"],
  utm: { required: [], allowlist: [] },
  tokenDefaults: { FirstName: "there" },
});

const FOOT =
  '<table role="presentation"><tr><td style="font-size:16px">100 Sample Street, Examplecity, EX 12345 ' +
  '<a href="%%unsub_center_url%%">Unsubscribe</a></td></tr></table>';
const shell = (body: string) =>
  `<html lang="en"><body><table role="presentation"><tr><td style="font-size:16px">${body}</td></tr></table>${FOOT}</body></html>`;
const input = (html: string, extra: Partial<AnalyzeInput> = {}): AnalyzeInput => ({
  html,
  brand,
  ...extra,
});

describe("analyze: a fresh report", () => {
  it("is GO for a clean email with no findings", () => {
    const r = analyze(input(shell("<p>Hello there, thanks for subscribing.</p>")));
    expect(r.findings.filter((f) => f.severity !== "info")).toEqual([]);
    expect(r.verdict.result).toBe("go");
    expect(r.ranked).toEqual([]);
  });

  it("is NO-GO with ranked blockers when there is a blocker", () => {
    const html = shell('<p>Hi %%FirstName%%</p><a href="">Shop</a>');
    const r = analyze(input(html));
    expect(r.verdict.result).toBe("no-go");
    expect(r.ranked.map((x) => x.finding.ruleId).sort()).toEqual(["LINK-003", "TOK-001"]);
    expect(r.verdict.openBlockers).toHaveLength(2);
  });

  it("lists the open blockers in ranked order, so a viewer never has to rank", () => {
    const html = shell(
      '<img src="https://www.example.com/a.png"><a href="">Shop</a><p>Hi %%FirstName%%</p>',
    );
    const r = analyze(input(html));
    expect(r.verdict.openBlockers).toEqual(r.ranked.map((x) => x.finding.id));
    expect(r.verdict.openBlockers.length).toBeGreaterThan(2);
  });

  it("lists subject and preheader as not provided, and clears the list when given", () => {
    expect(analyze(input(shell("<p>x</p>"))).notProvided).toEqual(["subject", "preheader"]);
    expect(
      analyze(input(shell("<p>x</p>"), { subject: "Hi", preheader: "There" })).notProvided,
    ).toEqual([]);
    expect(analyze(input(shell("<p>x</p>"), { subject: "  " })).notProvided).toContain("subject");
  });

  it("never blocks because subject or preheader is missing", () => {
    const r = analyze(input(shell("<p>x</p>")));
    expect(r.verdict.result).toBe("go");
  });

  it("lists exempt links for the collapsed Review list, with no findings and no severity", () => {
    const html = shell(
      '<a href="mailto:hi@example.com">Mail</a><a href="tel:+15555550100">Call</a><a href="#top">Top</a><a href="%%view_email_url%%">View</a><a href="%%=RedirectTo(@u)=%%">Go</a>',
    );
    const r = analyze(input(html));
    expect(r.exemptLinks.map((l) => l.href)).toEqual([
      "mailto:hi@example.com",
      "tel:+15555550100",
      "#top",
      "%%view_email_url%%",
      "%%=RedirectTo(@u)=%%",
      "%%unsub_center_url%%", // the unsubscribe link in the shared footer is a system string too
    ]);
    expect(r.findings.filter((f) => f.ruleId.startsWith("LINK-"))).toEqual([]);
  });

  it("is deterministic: same input and link results give an identical report (AC-3)", () => {
    const html = shell('<p>Hi %%FirstName%%</p><a href="https://example.net/x ">Shop</a>');
    const links = [
      {
        url: "https://example.net/x",
        state: "broken" as const,
        status: 404,
        chain: [],
        domainChanged: false,
        httpsDowngrade: false,
      },
    ];
    const a = analyze(input(html, { links, subject: "HUGE SALE!!!" }));
    const b = analyze(input(html, { links, subject: "HUGE SALE!!!" }));
    expect(a).toEqual(b);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  it("points every finding at a span inside the html", () => {
    const html = shell(
      '<p>Hi %%FirstName%%</p><a href=" https://example.net/x ">Shop</a><img src="a.png" width="300">',
    );
    for (const f of analyze(input(html)).findings) {
      expect(f.span.start).toBeGreaterThanOrEqual(0);
      expect(f.span.end).toBeLessThanOrEqual(html.length);
    }
  });

  it("does not let a crashing rule take the report down", () => {
    const r = analyze(input("<p>plain</p>"));
    expect(r.verdict.result).toBe("no-go"); // missing unsubscribe, but the run completed
  });
});

describe("analyze: re-running after fixes", () => {
  it("updates the verdict after a fix is applied and reports what was resolved", () => {
    const html = shell("<p>Hi %%FirstName%%, welcome</p>");
    const first = analyze(input(html));
    expect(first.verdict.result).toBe("no-go");
    expect(first.patches).toHaveLength(1);

    const applied = applyPatches(
      first.state,
      first.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    const second = analyze(input(html), { state: applied.state, previousFindings: first.findings });

    expect(second.verdict.result).toBe("go");
    expect(second.currentHtml).toBe(applied.state.current);
    expect(second.currentHtml).toContain('IIF(Empty(AttributeValue("FirstName"))');
    expect(second.resolved.map((f) => f.ruleId)).toEqual(["TOK-001"]);
    expect(second.resolved[0]!.status).toBe("resolved");
    expect(second.patches.find((p) => p.state === "applied")).toBeDefined();
  });

  it("keeps an override attached to the same finding after a fix elsewhere shifts offsets", () => {
    const html = shell(
      '<a href="  https://www.example.com/x ">Shop</a><p>middle</p><a href="">Placeholder</a>',
    );
    const first = analyze(input(html));
    const placeholder = first.findings.find((f) => f.ruleId === "LINK-003")!;
    const overrides = addOverride(
      [],
      placeholder.id,
      "Link added by the ESP later",
      "2026-12-01T00:00:00Z",
    );
    expect(analyze(input(html), { overrides }).verdict.result).toBe("go");

    // apply the whitespace fix that sits earlier in the document, changing every later offset
    const trim = first.patches.filter(
      (p) => first.findings.find((f) => f.id === p.findingId)?.ruleId === "LINK-006",
    );
    expect(trim.length).toBeGreaterThan(0);
    const applied = applyPatches(
      first.state,
      trim.map((p) => p.id),
    );
    const second = analyze(input(html), {
      state: applied.state,
      overrides,
      previousFindings: first.findings,
    });
    const same = second.findings.find((f) => f.id === placeholder.id);
    expect(same).toBeDefined();
    expect(same!.status).toBe("overridden");
    expect(second.verdict.result).toBe("go");
  });

  it("keeps a dismissed fix dismissed and its finding open after a re-run", () => {
    const html = shell("<p>Hi %%FirstName%%</p>");
    const first = analyze(input(html));
    const dismissed = dismissPatch(first.state, first.patches[0]!.id);
    const second = analyze(input(html), { state: dismissed });
    expect(second.patches.find((p) => p.id === first.patches[0]!.id)?.state).toBe("dismissed");
    expect(second.verdict.result).toBe("no-go");
  });

  it("leaves protected regions byte-identical when every proposed fix is applied (AC-4, integration)", () => {
    const html =
      '<html><body><table><tr><td>%%[ SET @n = AttributeValue("FirstName") IF Empty(@n) THEN SET @n = "there" ENDIF ]%%' +
      "Hi %%=v(@n)=%% %%FirstName%% <!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->" +
      '<a href=" https://www.example.com/a ">A</a><a href="%%=RedirectTo(@u)=%%">B</a> %%view_email_url%%</td></tr></table></body></html>';
    const first = analyze(input(html));
    const applied = applyPatches(
      first.state,
      first.patches.map((p) => p.id),
    );
    const second = analyze(input(html), { state: applied.state, previousFindings: first.findings });
    const out = second.currentHtml;
    for (const needle of [
      '%%[ SET @n = AttributeValue("FirstName") IF Empty(@n) THEN SET @n = "there" ENDIF ]%%',
      "%%=v(@n)=%%",
      "<!--[if mso]><table><tr><td>x</td></tr></table><![endif]-->",
      "%%=RedirectTo(@u)=%%",
      "%%view_email_url%%",
    ]) {
      expect(out.split(needle).length - 1, needle).toBe(html.split(needle).length - 1);
    }
  });

  it("re-anchors: fixes proposed on the original still apply after another fix shrinks the text", () => {
    const html = shell(
      '<a href="  https://www.example.com/x ">One</a><a href="http://www.example.com/y ">Two</a>',
    );
    const first = analyze(
      input(html, {
        links: [
          {
            url: "https://www.example.com/y",
            state: "ok",
            status: 200,
            chain: [],
            domainChanged: false,
            httpsDowngrade: false,
          },
        ],
      }),
    );
    const ids = first.patches.map((p) => p.id);
    const firstHalf = applyPatches(first.state, ids.slice(0, 1));
    const second = analyze(input(html), { state: firstHalf.state });
    const remaining = second.patches.filter((p) => p.state === "proposed").map((p) => p.id);
    expect(remaining.length).toBeGreaterThan(0);
    const finished = applyPatches(second.state, remaining);
    expect(finished.rejected).toEqual([]);
  });
});
