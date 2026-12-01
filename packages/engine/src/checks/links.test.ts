import { describe, expect, it } from "vitest";
import { findProtectedRegions } from "../parser/protected.js";
import { applyPatches, createPatchState } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import type { LinkResult } from "../schema/index.js";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const a = (href: string, text = "Shop now") => `<a href="${href}">${text}</a>`;
const res = (url: string, extra: Partial<LinkResult> = {}): LinkResult => ({
  url,
  state: "ok",
  status: 200,
  chain: [],
  domainChanged: false,
  httpsDowngrade: false,
  ...extra,
});
const brand = { brand: "t", ownDomains: ["example.com"] };
const run = (html: string, links: LinkResult[] = [], b: object = brand) =>
  analyzeForTest(html, { links, brand: { brand: "t", ...b } });
const rule = (html: string, id: string, links: LinkResult[] = [], b: object = brand) =>
  withRule(run(html, links, b).findings, id);

function fixed(html: string, links: LinkResult[] = []): string {
  const r = run(html, links);
  const state = createPatchState(html, findProtectedRegions(html, sfmcProfile), r.patches);
  return applyPatches(
    state,
    r.patches.map((p) => p.id),
  ).state.current;
}

describe("exempt links", () => {
  it("produce no link findings at all", () => {
    for (const h of [
      "mailto:hello@example.com",
      "tel:+15555550100",
      "#top",
      "%%unsub_center_url%%",
      "%%view_email_url%%",
      "%%=RedirectTo(@url)=%%",
      "%%=RedirectTo(@url)=%%?x=1",
    ]) {
      const f = run(a(h)).findings.filter((x) => x.ruleId.startsWith("LINK-"));
      expect(f, h).toEqual([]);
    }
  });
});

describe("LINK-001 / LINK-002: the www rule", () => {
  const url = "https://example.net/sale";

  it("blocks an apex link that is confirmed not live, and the www fix applies exactly", () => {
    const html = a(url);
    const links = [res(url, { state: "broken", status: 404, wwwHostResolves: true })];
    const f = rule(html, "LINK-001", links);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: "blocker", category: "link" });
    expect(textOf(html, f[0]!)).toBe(url);
    expect(fixed(html, links)).toBe(a("https://www.example.net/sale"));
    expect(rule(html, "LINK-002", links)).toEqual([]);
  });

  it("only warns (Review) when the apex link lands on a live page", () => {
    const links = [res(url, { wwwHostResolves: true })];
    expect(rule(a(url), "LINK-001", links)).toEqual([]);
    const f = rule(a(url), "LINK-002", links);
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
  });

  it("offers no www fix unless the www host is confirmed to resolve", () => {
    for (const w of [false, undefined]) {
      const links = [
        res(url, {
          state: "broken",
          status: 500,
          ...(w === undefined ? {} : { wwwHostResolves: w }),
        }),
      ];
      expect(run(a(url), links).patches, String(w)).toEqual([]);
    }
  });

  it("never blocks an unverified or unchecked apex link (Review warning only)", () => {
    for (const links of [
      [res(url, { state: "unverified", unverifiedReason: "bot-protection" })],
      [res(url, { state: "unverified", unverifiedReason: "timeout" })],
      [],
    ]) {
      const html = a(url);
      expect(rule(html, "LINK-001", links)).toEqual([]);
      expect(rule(html, "LINK-002", links)).toHaveLength(1);
      expect(
        run(html, links).findings.filter(
          (x) => x.severity === "blocker" && x.ruleId.startsWith("LINK-"),
        ),
      ).toEqual([]);
    }
  });

  it("passes www and other subdomains", () => {
    for (const h of [
      "https://www.example.com/a",
      "https://shop.example.com/a",
      "https://click.mail.example.com/a",
    ]) {
      expect(rule(a(h), "LINK-001"), h).toEqual([]);
      expect(rule(a(h), "LINK-002"), h).toEqual([]);
    }
  });

  it("understands two-level suffixes", () => {
    expect(rule(a("https://example.co.uk/a"), "LINK-002")).toHaveLength(1);
    expect(rule(a("https://www.example.co.uk/a"), "LINK-002")).toEqual([]);
  });

  it("leaves suspicious hosts to LINK-007 (no www finding for shorteners, IPs, punycode)", () => {
    for (const h of ["https://bit.ly/abc", "https://xn--exmple-cua.com/", "https://8.8.8.8/x"]) {
      expect(rule(a(h), "LINK-001"), h).toEqual([]);
      expect(rule(a(h), "LINK-002"), h).toEqual([]);
    }
  });
});

describe("LINK-003: empty or placeholder href", () => {
  it("blocks empty, hash-only, javascript:, and placeholder values", () => {
    for (const h of [
      "",
      "   ",
      "#",
      "javascript:void(0)",
      "JavaScript:alert(1)",
      "TBD",
      "[link]",
      "your-link-here",
      "example.com",
      "https://example.com",
    ]) {
      const html = a(h);
      const f = rule(html, "LINK-003");
      expect(f, JSON.stringify(h)).toHaveLength(1);
      expect(f[0]!.severity).toBe("blocker");
      expect(textOf(html, f[0]!)).toContain("href");
    }
  });

  it("passes anchors, real URLs and example.com URLs that have a path", () => {
    for (const h of [
      "#top",
      "#section-2",
      "https://www.example.com/",
      "https://example.com/sale",
      "https://www.example.com/x",
    ]) {
      expect(rule(a(h), "LINK-003"), h).toEqual([]);
    }
  });

  it("does not also report other link rules on a placeholder", () => {
    const f = run(a("TBD")).findings.filter((x) => x.ruleId.startsWith("LINK-"));
    expect(f.map((x) => x.ruleId)).toEqual(["LINK-003"]);
  });
});

describe("LINK-004: http instead of https", () => {
  const http = "http://www.example.com/terms";

  it("warns, and upgrades the scheme only if https is confirmed to respond", () => {
    const html = a(http);
    expect(rule(html, "LINK-004")[0]!.severity).toBe("warning");
    expect(run(html).patches).toEqual([]);
    const links = [res("https://www.example.com/terms")];
    expect(fixed(html, links)).toBe(a("https://www.example.com/terms"));
  });

  it("offers no fix when the https version is broken or unverified", () => {
    for (const state of ["broken", "unverified"] as const) {
      expect(run(a(http), [res("https://www.example.com/terms", { state })]).patches).toEqual([]);
    }
  });

  it("does not fire for https links or for local hosts (LINK-005 covers those)", () => {
    expect(rule(a("https://www.example.com/x"), "LINK-004")).toEqual([]);
    expect(rule(a("http://localhost:3000/y"), "LINK-004")).toEqual([]);
  });
});

describe("LINK-005: local, staging or internal host", () => {
  it("blocks localhost, private and link-local addresses, and staging-style hosts", () => {
    for (const h of [
      "https://localhost:3000/y",
      "http://127.0.0.1/x",
      "https://192.168.1.10/offer",
      "https://10.0.0.1/x",
      "https://169.254.169.254/latest",
      "https://app.internal/x",
      "https://staging.example.com/x",
      "https://dev.example.com/x",
      "https://test.example.com/x",
      "https://qa.example.com/x",
      "https://stage.example.com/x",
      "https://www.staging-example.com/x",
    ]) {
      const f = rule(a(h), "LINK-005");
      expect(f, h).toHaveLength(1);
      expect(f[0]!.severity).toBe("blocker");
    }
  });

  it("passes look-alike words that are not the host label, and path or query mentions", () => {
    for (const h of [
      "https://latest.example.com/x",
      "https://www.example.com/staging-guide",
      "https://www.example.com/?env=test",
      "https://protest.example.com/x",
      "https://shop.example.com/x",
    ]) {
      expect(rule(a(h), "LINK-005"), h).toEqual([]);
    }
  });

  it("does not run live-link rules on an internal host", () => {
    const h = "https://staging.example.com/x";
    const links = [res(h, { state: "broken", status: 404 })];
    const ids = run(a(h), links)
      .findings.filter((x) => x.ruleId.startsWith("LINK-"))
      .map((x) => x.ruleId);
    expect(ids).toEqual(["LINK-005"]);
  });
});

describe("LINK-006: stray whitespace", () => {
  it("warns on leading and trailing whitespace and the trim fix is exact", () => {
    const html = a("  https://www.example.com/x \n");
    const f = rule(html, "LINK-006");
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
    expect(fixed(html)).toBe(a("https://www.example.com/x"));
  });

  it("still applies the other rules to the trimmed URL", () => {
    expect(rule(a("https://example.net/x "), "LINK-002")).toHaveLength(1);
  });

  it("passes clean hrefs", () => {
    expect(rule(a("https://www.example.com/x"), "LINK-006")).toEqual([]);
  });

  it("trims safely next to a token without touching it", () => {
    const html = a("https://www.example.com/x?u=%%_subscriberkey%% ");
    expect(fixed(html)).toBe(a("https://www.example.com/x?u=%%_subscriberkey%%"));
  });
});

describe("LINK-007: suspicious links", () => {
  const one = (h: string) => rule(a(h), "LINK-007");

  it("flags raw IP hosts, shorteners, punycode and user@host tricks (one finding per link)", () => {
    for (const h of [
      "https://8.8.8.8/x",
      "https://bit.ly/abc",
      "https://www.bit.ly/abc",
      "https://xn--exmple-cua.com/",
      "https://www.example.com@evil.example/",
    ]) {
      const f = one(h);
      expect(f, h).toHaveLength(1);
      expect(f[0]!.severity).toBe("warning");
    }
  });

  it("flags a lookalike of an own domain", () => {
    expect(one("https://www.examp1e.com/")).toHaveLength(1);
    expect(one("https://exampie.com/x")).toHaveLength(1);
  });

  it("does not flag own domains, their subdomains, or unrelated domains", () => {
    for (const h of [
      "https://www.example.com/",
      "https://shop.example.com/",
      "https://www.contoso.com/",
      "https://www.example.org/",
    ]) {
      expect(one(h), h).toEqual([]);
    }
  });

  it("flags mixed scripts in one hostname", () => {
    expect(one("https://www.exаmple.com/")).toHaveLength(1); // Cyrillic a
  });

  it("combines several reasons into a single finding", () => {
    const f = one("https://192.168.1.10@bit.ly/x");
    expect(f).toHaveLength(1);
    expect((f[0]!.evidence?.reasons as string[]).length).toBeGreaterThan(1);
  });

  it("flags a private IP as both internal (LINK-005) and raw IP (LINK-007)", () => {
    const ids = run(a("https://192.168.1.10/offer")).findings.map((x) => x.ruleId);
    expect(ids).toEqual(expect.arrayContaining(["LINK-005", "LINK-007"]));
  });
});

describe("LINK-008: anchor text shows a different domain", () => {
  it("warns when the text is a URL for another domain", () => {
    const html = a("https://www.other.net/x", "www.example.com/deal");
    const f = rule(html, "LINK-008");
    expect(f).toHaveLength(1);
    expect(textOf(html, f[0]!)).toBe(html);
  });

  it("passes the same registrable domain, ordinary text and tokenized links", () => {
    expect(rule(a("https://click.example.com/x", "www.example.com/deal"), "LINK-008")).toEqual([]);
    expect(rule(a("https://www.other.net/x", "Shop the sale"), "LINK-008")).toEqual([]);
    expect(rule(a("https://www.other.net/x", "Visit example.com today"), "LINK-008")).toEqual([]);
    expect(rule(a("%%=RedirectTo(@u)=%%", "www.example.com/deal"), "LINK-008")).toEqual([]);
    expect(rule(a("https://%%domain%%/x", "www.example.com"), "LINK-008")).toEqual([]);
  });
});

describe("LINK-009: broken link", () => {
  const url = "https://www.example.com/missing";

  it("blocks a link confirmed broken", () => {
    const f = rule(a(url), "LINK-009", [res(url, { state: "broken", status: 404 })]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: "blocker" });
    expect(f[0]!.evidence).toMatchObject({ status: 404 });
  });

  it("never blocks on ok, redirect, unverified, or missing results", () => {
    for (const links of [
      [res(url)],
      [res(url, { state: "ok-redirect", domainChanged: true })],
      [res(url, { state: "unverified", unverifiedReason: "bot-protection" })],
      [],
    ]) {
      expect(rule(a(url), "LINK-009", links)).toEqual([]);
    }
  });

  it("reports an apex broken link only once, as LINK-001", () => {
    const apex = "https://example.net/gone";
    const ids = run(a(apex), [res(apex, { state: "broken", status: 404 })]).findings.map(
      (x) => x.ruleId,
    );
    expect(ids).toContain("LINK-001");
    expect(ids).not.toContain("LINK-009");
  });

  it("is at most a warning when the link was checked with a generated sample value", () => {
    const raw = "https://www.example.com/p?pid=%%ProductID%%";
    const sample = "https://www.example.com/p?pid=SKU-1001";
    const f = rule(a(raw), "LINK-009", [res(sample, { state: "broken", status: 404 })], {
      ownDomains: ["example.com"],
      tokenSampleValues: { ProductID: "SKU-1001" },
    });
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
  });
});

describe("LINK-010 and LINK-011: redirects and soft 404", () => {
  const url = "https://www.example.com/r";

  it("warns on a domain change, an https downgrade, or a chain over 5 hops", () => {
    for (const extra of [
      {
        domainChanged: true,
        chain: [
          "https://a.example.net/1",
          "https://b.example.net/2",
          "https://www.example.net/final",
        ],
      },
      { httpsDowngrade: true, chain: ["http://www.example.com/final"] },
      { chain: ["1", "2", "3", "4", "5", "6"].map((n) => `https://www.example.com/${n}`) },
    ]) {
      const f = rule(a(url), "LINK-010", [res(url, { state: "ok-redirect", ...extra })]);
      expect(f, JSON.stringify(extra)).toHaveLength(1);
      expect(f[0]!.severity).toBe("warning");
    }
  });

  it("offers the final URL only when the redirect stays on the same domain over https", () => {
    const final = "https://www.example.com/final";
    const long = {
      state: "ok-redirect" as const,
      resolvedUrl: final,
      chain: ["1", "2", "3", "4", "5", "6"].map((n) => `https://www.example.com/${n}`),
    };
    expect(fixed(a(url), [res(url, long)])).toBe(a(final));
    expect(run(a(url), [res(url, { ...long, domainChanged: true })]).patches).toEqual([]);
    expect(run(a(url), [res(url, { ...long, httpsDowngrade: true })]).patches).toEqual([]);
  });

  it("does not warn about a plain ok link", () => {
    expect(rule(a(url), "LINK-010", [res(url)])).toEqual([]);
  });

  it("warns on a soft 404 landing page", () => {
    const f = rule(a(url), "LINK-011", [
      res(url, { landing: { title: "Page not found", soft404: true } }),
    ]);
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
    expect(
      rule(a(url), "LINK-011", [res(url, { landing: { title: "Sale", soft404: false } })]),
    ).toEqual([]);
  });
});

describe("LINK-012 and tokenized links: unverified, never a blocker", () => {
  it("reports an unverified link as info with the reason", () => {
    const url = "https://www.example.com/protected";
    for (const reason of ["bot-protection", "timeout"] as const) {
      const f = rule(a(url), "LINK-012", [
        res(url, { state: "unverified", unverifiedReason: reason }),
      ]);
      expect(f).toHaveLength(1);
      expect(f[0]!.severity).toBe("info");
      expect(f[0]!.evidence).toMatchObject({ reason });
    }
  });

  it("treats a link containing a token as unverified (tokenized) when it cannot be resolved", () => {
    const raw = "https://www.example.com/p?pid=%%ProductID%%";
    const f = rule(a(raw), "LINK-012");
    expect(f).toHaveLength(1);
    expect(f[0]!.evidence).toMatchObject({ reason: "tokenized" });
    expect(
      run(a(raw)).findings.filter(
        (x) => x.severity === "blocker" && (x.ruleId.startsWith("LINK-") || x.ruleId === "TOK-001"),
      ),
    ).toEqual([]);
  });

  it("resolves a tokenized link with a brand sample value and then checks it", () => {
    const raw = "https://www.example.com/p?pid=%%ProductID%%";
    const sample = "https://www.example.com/p?pid=SKU-1001";
    const b = { ownDomains: ["example.com"], tokenSampleValues: { ProductID: "SKU-1001" } };
    expect(rule(a(raw), "LINK-012", [res(sample)], b)).toEqual([]);
    // resolved with a sample but no result supplied yet: not checked, so nothing to report
    expect(rule(a(raw), "LINK-012", [], b)).toEqual([]);
  });

  it("does not report a link that simply has no result (not checked)", () => {
    expect(rule(a("https://www.example.com/x"), "LINK-012")).toEqual([]);
  });

  it("whatever the link results, unverified results never produce a blocker (property-style sweep)", () => {
    const hrefs = [
      "https://example.net/a",
      "https://www.example.com/a",
      "https://shop.example.com/a",
      "http://www.example.com/a",
      "https://www.example.com/p?x=%%Tok%%",
    ];
    for (const href of hrefs) {
      for (const reason of ["bot-protection", "timeout", "tokenized"] as const) {
        const links = [res(href, { state: "unverified", unverifiedReason: reason })];
        const blockers = run(a(href), links).findings.filter((x) => x.severity === "blocker");
        expect(
          blockers.filter((x) => x.ruleId.startsWith("LINK-")),
          `${href} ${reason}`,
        ).toEqual([]);
      }
    }
  });
});

describe("link rules: determinism and spans", () => {
  it("is deterministic", () => {
    const html = a("https://example.net/x ") + a("http://www.example.com/y") + a("TBD");
    expect(run(html)).toEqual(run(html));
  });

  it("every link finding points at text inside the link", () => {
    const html =
      a("https://example.net/x ") +
      a("http://www.example.com/y") +
      a("TBD") +
      a("https://staging.example.com/z");
    for (const f of run(html).findings.filter((x) => x.ruleId.startsWith("LINK-"))) {
      expect(html.slice(f.span.start, f.span.end).length, f.ruleId).toBeGreaterThan(0);
    }
  });
});
