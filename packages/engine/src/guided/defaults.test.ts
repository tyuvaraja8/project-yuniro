import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { BrandConfigSchema, defaultBrand } from "../config/brand.js";
import { parse } from "../parser/parse.js";
import { applyPatches } from "../patch/engine.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import type { Finding } from "../schema/index.js";
import { buildAutoFixes, suggestValue } from "./defaults.js";

const page = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}<p><a href="%%unsub_center_url%%">Unsubscribe</a> 1 Sample Street, Springfield 12345</p></body></html>`;

const brand = BrandConfigSchema.parse({
  brand: "b",
  ownDomains: ["example.com"],
  tokenDefaults: { City: "your area" },
});
const ctx = (over: Record<string, unknown> = {}) => ({ brand, profile: sfmcProfile, ...over });

function finding(html: string, ruleId: string, subject?: string): Finding {
  const report = analyze({ html, brand, links: [], ...(subject ? { subject } : {}) });
  const f = report.findings.find((x) => x.ruleId === ruleId && x.status === "open");
  if (!f) throw new Error(`no ${ruleId} finding`);
  return f;
}
const suggest = (html: string, ruleId: string, extra: Record<string, unknown> = {}) =>
  suggestValue(
    parse(html, sfmcProfile),
    finding(html, ruleId, extra.subject as string | undefined),
    ctx(extra),
  );

describe("suggested values: links", () => {
  it("a staging link goes to the same page on www, over https", () => {
    expect(suggest(page('<a href="https://staging.example.com/p?a=1">Shop</a>'), "LINK-005")).toBe(
      "https://www.example.com/p?a=1",
    );
    expect(suggest(page('<a href="http://qa.example.com/sale">Shop</a>'), "LINK-005")).toBe(
      "https://www.example.com/sale",
    );
  });

  it("offers nothing for a local host it can not map", () => {
    expect(
      suggest(page('<a href="https://localhost:3000/x">Shop</a>'), "LINK-005"),
    ).toBeUndefined();
  });

  it("an empty link goes to the first own domain's home page, only when the brand names one", () => {
    const html = page('<a href="">Shop</a>');
    expect(suggest(html, "LINK-003")).toBe("https://www.example.com/");
    const none = suggestValue(parse(html, sfmcProfile), finding(html, "LINK-003"), {
      brand: defaultBrand,
      profile: sfmcProfile,
    });
    expect(none).toBeUndefined();
  });
});

describe("suggested values: images", () => {
  const img = (src: string, alt = "") =>
    `<img src="${src}" width="600" height="300"${alt ? ` alt="${alt}"` : ""}>`;

  it("describes an image from its file name when that has real words", () => {
    expect(suggest(page(img("https://www.example.com/img/spring-hero.jpg")), "IMG-001")).toBe(
      "Spring hero",
    );
    expect(suggest(page(img("https://www.example.com/img/Hero_Banner-2.png")), "IMG-001")).toBe(
      "Hero banner",
    );
  });

  it("replaces a file-name alt text the same way", () => {
    expect(
      suggest(page(img("https://www.example.com/img/spring-hero.jpg", "image1.jpg")), "IMG-002"),
    ).toBe("Spring hero");
  });

  it("offers nothing when the file name says nothing", () => {
    expect(
      suggest(page(img("https://www.example.com/img/IMG_2034.jpg")), "IMG-001"),
    ).toBeUndefined();
    expect(suggest(page(img("https://www.example.com/img/a1.jpg")), "IMG-001")).toBeUndefined();
  });
});

describe("suggested values: personalization, text, subject", () => {
  it("uses the brand's token default, else a plain greeting word for a first name, else nothing", () => {
    expect(suggest(page("<p>Hi %%City%%</p>"), "TOK-001")).toBe("your area");
    expect(suggest(page("<p>Hi %%FirstName%%</p>"), "TOK-001")).toBe("there");
    expect(suggest(page("<p>Order %%OrderId%%</p>"), "TOK-001")).toBeUndefined();
  });

  it("raises small text to the brand's minimum", () => {
    const html = page('<p style="font-size:12px;">Tiny</p>');
    expect(suggest(html, "A11Y-005")).toBe("14");
    const strict = BrandConfigSchema.parse({ brand: "s", accessibility: { minFontPx: 16 } });
    expect(
      suggestValue(parse(html, sfmcProfile), finding(html, "A11Y-005"), {
        brand: strict,
        profile: sfmcProfile,
      }),
    ).toBe("16");
  });

  it("words a vague link from where it goes", () => {
    expect(
      suggest(page('<a href="https://www.example.com/spring-sale">Click here</a>'), "A11Y-002"),
    ).toBe("View spring sale");
    expect(suggest(page('<a href="https://www.example.com/">Click here</a>'), "A11Y-002")).toBe(
      "Visit example.com",
    );
  });

  it("shortens a long subject at a word boundary, under the warning length", () => {
    const subject =
      "An extremely long subject line that keeps going well past the point where any inbox would show it all";
    const html = page("<p>Hi</p>");
    const v = suggest(html, "SUBJ-002", { subject });
    expect(v).toBeDefined();
    expect(v!.length).toBeLessThanOrEqual(50);
    expect(subject.startsWith(v!)).toBe(true);
    expect(v!.endsWith(" ")).toBe(false);
  });

  it("offers nothing where only a person knows: broken links, leftover text, AI notes", () => {
    const f = (ruleId: string, source: "rule" | "llm" = "rule"): Finding => ({
      id: "x",
      ruleId,
      category: "link",
      severity: "warning",
      source,
      ...(source === "llm" ? { confidence: "medium" as const } : {}),
      span: { start: 0, end: 3 },
      message: "m",
      patchIds: [],
      status: "open",
    });
    const doc = parse("<p>abc</p>", sfmcProfile);
    for (const id of ["LINK-009", "LINK-011", "TXT-001"])
      expect(suggestValue(doc, f(id), ctx())).toBeUndefined();
    expect(suggestValue(doc, f("LLM-NOTE", "llm"), ctx())).toBeUndefined();
  });
});

describe("buildAutoFixes", () => {
  const html = page(
    '<p style="font-size:12px;color:#222222;">Fine print</p>' +
      "<p>Hello %%FirstName%%, %%OrderId%%</p>" +
      '<a href="https://staging.example.com/p">Shop</a>' +
      '<a href="">Nowhere</a>' +
      '<img src="https://www.example.com/img/spring-hero.jpg" width="600" height="300">' +
      '<a href="https://www.example.com/spring-sale">Click here</a>',
  );
  const run = () => {
    const report = analyze({ html, brand, links: [] });
    return { report, fixes: buildAutoFixes(parse(html, sfmcProfile), report.findings, ctx()) };
  };

  it("proposes one patch per fixable finding, each marked as a suggestion to check", () => {
    const { fixes } = run();
    const rules = new Set(fixes.patches.map((p) => p.findingId));
    expect(fixes.patches.length).toBeGreaterThanOrEqual(5);
    for (const p of fixes.patches) {
      expect(p).toMatchObject({ state: "proposed", origin: "rule", risk: "medium" });
      expect(p.reason).toMatch(/^Suggested/);
      expect(p.id.startsWith("g-")).toBe(true);
    }
    expect(rules.size).toBe(fixes.patches.length); // never two for one finding
  });

  it("says why each remaining finding was left for a person", () => {
    const { fixes, report } = run();
    const orderId = report.findings.find(
      (f) => f.ruleId === "TOK-001" && f.message.includes("OrderId"),
    );
    expect(orderId).toBeDefined();
    expect(fixes.skipped.some((s) => s.findingId === orderId!.id && s.reason.length > 10)).toBe(
      true,
    );
  });

  it("applies cleanly together, keeps protected code byte-identical, and clears the findings it fixed", () => {
    const { report, fixes } = run();
    const state = { ...report.state, patches: [...report.state.patches, ...fixes.patches] };
    const applied = applyPatches(
      state,
      fixes.patches.map((p) => p.id),
    );
    expect(applied.rejected).toEqual([]);
    expect(applied.applied).toHaveLength(fixes.patches.length);
    expect(applied.state.current).toContain("%%unsub_center_url%%");
    expect(applied.state.current).toContain("%%OrderId%%"); // no default for it, so untouched
    const after = analyze({ html, brand, links: [] }, { state: applied.state });
    for (const rule of ["LINK-005", "IMG-001", "A11Y-002", "A11Y-005"]) {
      expect(
        after.findings.filter((f) => f.ruleId === rule && f.status === "open"),
        rule,
      ).toEqual([]);
    }
  });

  it("never proposes two edits that overlap: the second finding on a link is skipped", () => {
    const two = page('<a href="https://staging.example.com/p">Click here</a>');
    const report = analyze({ html: two, brand, links: [] });
    const fixes = buildAutoFixes(parse(two, sfmcProfile), report.findings, ctx());
    for (const a of fixes.patches) {
      for (const b of fixes.patches) {
        if (a !== b) expect(a.end <= b.start || b.end <= a.start).toBe(true);
      }
    }
  });

  it("is deterministic: the same email gives the same patches", () => {
    expect(JSON.stringify(run().fixes)).toBe(JSON.stringify(run().fixes));
  });
});

describe("review fixes: safer suggestions", () => {
  it("never sends an unsubscribe, preferences or view-online link to the home page", () => {
    for (const text of [
      "Unsubscribe",
      "Manage preferences",
      "View in browser",
      "Update your email preferences",
      "Privacy policy",
    ]) {
      expect(suggest(page(`<a href="#">${text}</a>`), "LINK-003"), text).toBeUndefined();
    }
    expect(suggest(page('<a href="#">Shop the sale</a>'), "LINK-003")).toBe(
      "https://www.example.com/",
    );
  });

  it("uses the greeting fallback only for first-name tokens, not for a bare 'name'", () => {
    expect(suggest(page("<p>Hi %%FirstName%%</p>"), "TOK-001")).toBe("there");
    expect(suggest(page("<p>Hi %%first_name%%</p>"), "TOK-001")).toBe("there");
    expect(suggest(page("<p>Your %%name%% order</p>"), "TOK-001")).toBeUndefined();
    expect(suggest(page("<p>Dear %%LastName%%</p>"), "TOK-001")).toBeUndefined();
  });

  it("does not describe an image from a hash-like file name", () => {
    const img = (name: string) =>
      `<img src="https://www.example.com/img/${name}" width="600" height="300">`;
    expect(suggest(page(img("deadbeef.png")), "IMG-001")).toBeUndefined();
    expect(suggest(page(img("0a1b2c3d4e5f.jpg")), "IMG-001")).toBeUndefined();
    expect(suggest(page(img("cafe-menu.png")), "IMG-001")).toBe("Cafe menu");
  });

  it("drops the staging label instead of inventing a www host, and keeps entities as the page wrote them", () => {
    expect(suggest(page('<a href="https://staging.example.com/p">Shop</a>'), "LINK-005")).toBe(
      "https://www.example.com/p",
    );
    expect(suggest(page('<a href="https://dev.shop.example.com/p">Shop</a>'), "LINK-005")).toBe(
      "https://shop.example.com/p",
    );
    const html = page('<a href="https://qa.example.com/p?a=1&amp;b=2">Shop</a>');
    const report = analyze({ html, brand, links: [] });
    const fixes = buildAutoFixes(parse(html, sfmcProfile), report.findings, ctx());
    const patch = fixes.patches.find((p) => p.replacement.startsWith("href="));
    expect(patch?.replacement).toBe('href="https://www.example.com/p?a=1&amp;b=2"');
  });
});

describe("buildAutoFixes: a weekday that does not match its date", () => {
  const fix = (body: string) => {
    const html = page(body);
    const report = analyze({ html, brand, links: [] });
    return buildAutoFixes(parse(html, sfmcProfile), report.findings, ctx()).patches.find(
      (p) => p.reason.includes("Friday") || p.reason.includes("Fri"),
    );
  };

  it("corrects the weekday word and leaves the date alone", () => {
    expect(fix("<p>Join us Saturday, March 14, 2025 at noon.</p>")?.replacement).toBe(
      "Friday, March 14, 2025",
    );
  });

  it("keeps a short form short", () => {
    expect(fix("<p>Join us Sat, Mar 14, 2025 at noon.</p>")?.replacement).toBe("Fri, Mar 14, 2025");
  });

  it("does nothing when the weekday is right", () => {
    const html = page("<p>Join us Friday, March 14, 2025 at noon.</p>");
    const report = analyze({ html, brand, links: [] });
    const out = buildAutoFixes(parse(html, sfmcProfile), report.findings, ctx());
    expect(out.patches.some((p) => p.replacement.includes("March 14"))).toBe(false);
  });
});
