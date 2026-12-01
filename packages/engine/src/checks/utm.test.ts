import { describe, expect, it } from "vitest";
import { findProtectedRegions } from "../parser/protected.js";
import { applyPatches, createPatchState } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { analyzeForTest, textOf, withRule } from "./testing.js";

const a = (href: string, text = "Shop") => `<a href="${href}">${text}</a>`;
const U = "utm_source=email&utm_medium=newsletter&utm_campaign=spring_sale";
const base = "https://www.example.com";
const brand = {
  brand: "t",
  ownDomains: ["example.com"],
  utm: {
    required: ["utm_source", "utm_medium", "utm_campaign"],
    campaignPattern: "^[a-z0-9_]+$",
    allowlist: [] as string[],
  },
};
const run = (html: string, b: object = brand) => analyzeForTest(html, { brand: b });
const rule = (html: string, id: string, b: object = brand) => withRule(run(html, b).findings, id);

function fixed(html: string): string {
  const r = run(html);
  const state = createPatchState(html, findProtectedRegions(html, sfmcProfile), r.patches);
  return applyPatches(
    state,
    r.patches.map((p) => p.id),
  ).state.current;
}

describe("UTM-001: required parameter missing", () => {
  it("warns on an own-domain link with no UTMs, naming what is missing", () => {
    const html = a(`${base}/about`);
    const f = rule(html, "UTM-001");
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ severity: "warning", category: "utm" });
    expect(f[0]!.evidence?.missing).toEqual(["utm_source", "utm_medium", "utm_campaign"]);
    expect(textOf(html, f[0]!)).toBe(`${base}/about`);
  });

  it("warns on a partial set", () => {
    const f = rule(a(`${base}/a?utm_source=email`), "UTM-001");
    expect(f[0]!.evidence?.missing).toEqual(["utm_medium", "utm_campaign"]);
  });

  it("passes a link with every required parameter, in any order or case of the name", () => {
    expect(rule(a(`${base}/a?${U}`), "UTM-001")).toEqual([]);
    expect(rule(a(`${base}/a?utm_campaign=x&UTM_SOURCE=y&utm_medium=z`), "UTM-001")).toEqual([]);
  });

  it("exempts mailto, tel, anchors, system strings, unsubscribe links and allowlisted links", () => {
    for (const h of [
      "mailto:a@example.com",
      "tel:+15555550100",
      "#top",
      "%%view_email_url%%",
      "%%=RedirectTo(@u)=%%",
    ]) {
      expect(rule(a(h), "UTM-001"), h).toEqual([]);
    }
    expect(rule(a(`${base}/leave`, "Unsubscribe"), "UTM-001")).toEqual([]);
    const allow = { ...brand, utm: { ...brand.utm, allowlist: [`${base}/legal`] } };
    expect(rule(a(`${base}/legal`), "UTM-001", allow)).toEqual([]);
  });

  it("only checks own-domain links when the brand lists own domains; every link otherwise", () => {
    expect(rule(a("https://www.contoso.com/x"), "UTM-001")).toEqual([]);
    const open = { ...brand, ownDomains: [] as string[] };
    expect(rule(a("https://www.contoso.com/x"), "UTM-001", open)).toHaveLength(1);
  });

  it("does nothing when the brand requires no parameters", () => {
    const none = { ...brand, utm: { required: [] as string[], allowlist: [] as string[] } };
    expect(rule(a(`${base}/x`), "UTM-001", none)).toEqual([]);
  });

  it("skips internal, placeholder and suspicious links (other rules own them)", () => {
    for (const h of [
      "https://staging.example.com/x",
      "TBD",
      "https://bit.ly/a",
      "https://www.examp1e.com/x",
    ]) {
      expect(rule(a(h), "UTM-001"), h).toEqual([]);
    }
  });

  it("proposes the missing parameters using the value the other links agree on, exactly", () => {
    const html =
      a(`${base}/a?${U}`) +
      a(`${base}/b?${U}`) +
      a(`${base}/c?utm_source=email&utm_campaign=spring_sale#top`);
    expect(fixed(html)).toBe(
      a(`${base}/a?${U}`) +
        a(`${base}/b?${U}`) +
        a(`${base}/c?utm_source=email&utm_campaign=spring_sale&utm_medium=newsletter#top`),
    );
  });

  it("starts a query string when the link has none, before any fragment", () => {
    const html = a(`${base}/a?${U}`) + a(`${base}/b#section`);
    expect(fixed(html)).toContain(`${base}/b?${U}#section`);
  });

  it("proposes no fix when no other link provides a value", () => {
    expect(run(a(`${base}/only`)).patches).toEqual([]);
  });
});

describe("UTM-002: inconsistent values", () => {
  const html =
    a(`${base}/a?${U}`) +
    a(`${base}/b?${U}`) +
    a(`${base}/c?utm_source=email&utm_medium=newsletter&utm_campaign=spring-sale`) +
    a(`${base}/d?${U}`);

  it("warns on each link whose value differs from the majority, pointing at the value", () => {
    const f = rule(html, "UTM-002");
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("warning");
    expect(textOf(html, f[0]!)).toBe("spring-sale");
    expect(f[0]!.evidence).toMatchObject({ param: "utm_campaign", majority: "spring_sale" });
  });

  it("aligns the value to the majority, exactly", () => {
    expect(fixed(html)).toContain("utm_campaign=spring_sale");
    expect(fixed(html)).not.toContain("spring-sale");
  });

  it("passes when all links agree, and ignores per-link parameters like utm_content", () => {
    const ok = a(`${base}/a?${U}&utm_content=hero`) + a(`${base}/b?${U}&utm_content=footer`);
    expect(rule(ok, "UTM-002")).toEqual([]);
  });

  it("needs at least two links to disagree", () => {
    expect(rule(a(`${base}/a?${U}`), "UTM-002")).toEqual([]);
  });

  it("breaks a tie deterministically by first appearance", () => {
    const tie =
      a(`${base}/a?${U}`) +
      a(`${base}/b?utm_source=email&utm_medium=newsletter&utm_campaign=other`);
    const f = rule(tie, "UTM-002");
    expect(f).toHaveLength(1);
    expect(f[0]!.evidence).toMatchObject({ majority: "spring_sale" });
  });
});

describe("UTM-003: casing and naming convention", () => {
  it("flags uppercase in a value as info and lowercases it exactly", () => {
    const html = a(`${base}/a?utm_source=email&utm_medium=newsletter&utm_campaign=Spring_Sale`);
    const f = rule(html, "UTM-003");
    expect(f).toHaveLength(1);
    expect(f[0]!.severity).toBe("info");
    expect(textOf(html, f[0]!)).toBe("Spring_Sale");
    expect(fixed(html)).toContain("utm_campaign=spring_sale");
  });

  it("flags a campaign that breaks the brand pattern (info, no fix)", () => {
    const html = a(`${base}/a?utm_source=email&utm_medium=newsletter&utm_campaign=spring-sale`);
    const r = run(html);
    expect(withRule(r.findings, "UTM-003")).toHaveLength(1);
    expect(r.patches.filter((p) => p.reason.toLowerCase().includes("lowercase"))).toEqual([]);
  });

  it("passes lowercase values that match the pattern", () => {
    expect(rule(a(`${base}/a?${U}`), "UTM-003")).toEqual([]);
  });

  it("never touches a value that contains a token", () => {
    const html = a(
      `${base}/a?utm_source=email&utm_medium=newsletter&utm_campaign=Sale_%%_subscriberkey%%`,
    );
    expect(run(html).patches).toEqual([]);
  });
});

describe("UTM rules: determinism", () => {
  it("is deterministic and never produces a blocker", () => {
    const html = a(`${base}/a`) + a(`${base}/b?utm_campaign=X`);
    expect(run(html)).toEqual(run(html));
    expect(
      run(html)
        .findings.filter((x) => x.ruleId.startsWith("UTM-"))
        .every((x) => x.severity !== "blocker"),
    ).toBe(true);
  });
});
