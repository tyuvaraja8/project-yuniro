import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyze, linkRequestsFor } from "../analyze.js";
import { BrandConfigSchema } from "../config/brand.js";
import { applyPatches } from "../patch/engine.js";
import { createLinkChecker } from "./index.js";
import { createLiveChecker } from "./live.js";
import { TransportError, type Transport, type TransportResponse } from "./transport.js";

const brand = BrandConfigSchema.parse({
  brand: "t",
  ownDomains: ["example.com", "example.net"],
  utm: { required: [], allowlist: [] },
});
const FOOT =
  '<p style="font-size:16px">100 Sample Street, Examplecity, EX 12345 <a href="%%unsub_center_url%%">Unsubscribe</a></p>';
const shell = (body: string) =>
  `<html lang="en"><body><table role="presentation"><tr><td style="font-size:16px">${body}</td></tr></table>${FOOT}</body></html>`;
const a = (href: string, text = "Shop the collection") => `<a href="${href}">${text}</a>`;

const pdf = (status: number, extra: Partial<TransportResponse> = {}): TransportResponse => ({
  status,
  headers: { "content-type": "application/pdf" },
  body: "",
  truncated: false,
  ...extra,
});

/** The whole internet, scripted: every URL maps to a response or a failure. */
function internet(map: Record<string, TransportResponse | TransportError>): Transport {
  return async (r) => {
    const hit = map[`${r.method} ${r.url.href}`];
    if (!hit) throw new TransportError("other", `unscripted ${r.method} ${r.url.href}`);
    if (hit instanceof TransportError) throw hit;
    return hit;
  };
}

const fast = { perHostDelayMs: 0, timeoutMs: 500 };

async function pipeline(html: string, map: Record<string, TransportResponse | TransportError>) {
  const checker = createLiveChecker({ transport: internet(map), ...fast });
  const requests = linkRequestsFor({ html, brand });
  const links = await checker.check(requests);
  return { links, report: analyze({ html, brand, links }), requests };
}

describe("engine + live checker, end to end (scripted internet)", () => {
  it("a 404 is a LINK-009 blocker; a bot-protected link is unverified info and never a blocker (AC-6)", async () => {
    const html = shell(
      a("https://www.example.com/gone") +
        a("https://www.example.com/guarded") +
        a("https://www.example.com/fine"),
    );
    const { report } = await pipeline(html, {
      "HEAD https://www.example.com/gone": pdf(404),
      "GET https://www.example.com/gone": pdf(404),
      "HEAD https://www.example.com/guarded": pdf(403, {
        headers: { "cf-mitigated": "challenge" },
      }),
      "GET https://www.example.com/guarded": pdf(403, {
        headers: { "cf-mitigated": "challenge" },
        body: "Just a moment...",
      }),
      "HEAD https://www.example.com/fine": pdf(200),
    });
    const rule = (id: string) => report.findings.filter((f) => f.ruleId === id);
    expect(rule("LINK-009")).toHaveLength(1);
    expect(rule("LINK-009")[0]!.severity).toBe("blocker");
    expect(rule("LINK-012")).toHaveLength(1);
    expect(rule("LINK-012")[0]).toMatchObject({
      severity: "info",
      evidence: { reason: "bot-protection" },
    });
    expect(
      report.findings
        .filter((f) => f.severity === "blocker" && f.ruleId.startsWith("LINK-"))
        .map((f) => f.ruleId),
    ).toEqual(["LINK-009"]);
  });

  it("an apex link that is dead gets LINK-001 and a www fix, because the www host was probed and works", async () => {
    const html = shell(a("https://example.net/sale"));
    const { report, requests, links } = await pipeline(html, {
      "HEAD https://example.net/sale": pdf(404),
      "GET https://example.net/sale": pdf(404),
      "HEAD https://www.example.net/sale": pdf(200),
    });
    expect(requests).toEqual([{ url: "https://example.net/sale", checkWww: true }]);
    const f = report.findings.find((x) => x.ruleId === "LINK-001")!;
    expect(f.severity).toBe("blocker");
    expect(f.patchIds).toHaveLength(1);

    const applied = applyPatches(
      report.state,
      report.patches.map((p) => p.id),
    );
    expect(applied.state.current).toContain('href="https://www.example.net/sale"');
    const again = analyze(
      { html, brand, links },
      { state: applied.state, previousFindings: report.findings },
    );
    expect(again.findings.filter((x) => x.ruleId === "LINK-001")).toEqual([]);
  });

  it("an http link gets the https fix only when the https page really answers", async () => {
    const html = shell(a("http://www.example.com/terms"));
    const withTwin = await pipeline(html, {
      "HEAD http://www.example.com/terms": pdf(200),
      "HEAD https://www.example.com/terms": pdf(200),
    });
    expect(withTwin.report.patches.some((p) => p.replacement === "s")).toBe(true);
    const noTwin = await pipeline(html, {
      "HEAD http://www.example.com/terms": pdf(200),
      "HEAD https://www.example.com/terms": new TransportError("refused", "no tls"),
    });
    expect(noTwin.report.patches.some((p) => p.replacement === "s")).toBe(false);
  });

  it("a redirect that ends on another domain is a LINK-010 warning, never a blocker", async () => {
    const html = shell(a("https://www.example.com/go"));
    const { report } = await pipeline(html, {
      "HEAD https://www.example.com/go": {
        status: 302,
        headers: { location: "https://www.example.org/landing" },
        body: "",
        truncated: false,
      },
      "HEAD https://www.example.org/landing": pdf(200),
    });
    const f = report.findings.filter((x) => x.ruleId === "LINK-010");
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
    expect(report.verdict.result).toBe("go");
  });

  it("with no network at all every link is unverified and the verdict is not affected", async () => {
    const html = shell(a("https://www.example.com/a") + a("https://example.net/b"));
    const { report } = await pipeline(html, {
      "HEAD https://www.example.com/a": new TransportError("dns-notfound", "nx"),
      "HEAD https://example.net/b": new TransportError("dns-notfound", "nx"),
      "HEAD https://www.example.net/b": new TransportError("dns-notfound", "nx"),
    });
    expect(report.findings.filter((f) => f.severity === "blocker")).toEqual([]);
    expect(report.verdict.result).toBe("go");
  });
});

describe("engine + recorded checker on the broken sample", () => {
  const dir = new URL("../../../../fixtures/emails/", import.meta.url);
  const read = (f: string) => readFileSync(new URL(f, dir), "utf8");

  it("gives the same report as handing the recorded results straight to analyze()", async () => {
    const html = read("broken-sample.html");
    const raw = JSON.parse(read("broken-sample.links.json")) as unknown[];
    const subject = read("broken-sample.subject.txt").trim();
    const preheader = read("broken-sample.preheader.txt").trim();
    const checker = createLinkChecker(
      { mode: "recorded", acknowledgeEgress: false },
      { recorded: raw },
    );
    const links = await checker.check(linkRequestsFor({ html, brand, subject, preheader }));
    const viaChecker = analyze({ html, brand, links, subject, preheader });
    const direct = analyze({ html, brand, links: raw as never, subject, preheader });
    expect(viaChecker.findings).toEqual(direct.findings);
    expect(viaChecker.verdict).toEqual(direct.verdict);
  });
});
