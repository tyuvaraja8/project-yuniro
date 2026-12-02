import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BrandConfigSchema, defaultBrand } from "../config/brand.js";
import { parse } from "../parser/parse.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { FindingSchema, PatchSchema } from "../schema/index.js";
import { RULE_CATALOG } from "./catalog.js";
import { propose, stableId } from "./helpers.js";
import { runChecks } from "./run.js";
import type { Check, CheckContext } from "./types.js";

const ctxFor = (html: string, extra: Partial<CheckContext> = {}): CheckContext => ({
  doc: parse(html, sfmcProfile),
  profile: sfmcProfile,
  brand: defaultBrand,
  links: new Map(),
  ...extra,
});

const flagFirstLink: Check = {
  name: "flag-first-link",
  run(ctx) {
    const l = ctx.doc.links[0];
    if (!l) return [];
    return [
      propose("LINK-006", { start: l.href.valueStart, end: l.href.valueEnd }, "Test finding.", {
        fixes: [
          {
            start: l.href.valueEnd,
            end: l.href.valueEnd,
            replacement: "?x=1",
            reason: "Append a parameter.",
            risk: "low",
          },
        ],
      }),
    ];
  },
};

describe("rule catalog", () => {
  it("lists every SPEC section 8 rule id with a category and default severity", () => {
    const ids = Object.keys(RULE_CATALOG);
    expect(ids).toHaveLength(35); // SPEC section 8's 33 plus CONS-001 and CONS-002 (Phase 3)
    for (const id of [
      "LINK-001",
      "UTM-003",
      "TOK-002",
      "SUBJ-003",
      "PRE-001",
      "IMG-002",
      "CMP-002",
      "TXT-001",
      "A11Y-005",
      "SPAM-002",
    ]) {
      expect(RULE_CATALOG[id], id).toBeDefined();
    }
    expect(RULE_CATALOG["LINK-009"]?.severity).toBe("blocker");
    expect(RULE_CATALOG["LINK-012"]?.severity).toBe("info");
    expect(RULE_CATALOG["SPAM-001"]?.severity).toBe("info");
  });
});

describe("stableId", () => {
  it("is deterministic and changes with any input", () => {
    expect(stableId("A", 1, 2, "x")).toBe(stableId("A", 1, 2, "x"));
    expect(stableId("A", 1, 2, "x")).not.toBe(stableId("A", 1, 2, "y"));
    expect(stableId("A", 1, 2, "x")).not.toBe(stableId("B", 1, 2, "x"));
    expect(stableId("A", 1, 2, "x")).not.toBe(stableId("A", 1, 3, "x"));
  });
});

describe("runChecks", () => {
  const html = '<a href="https://www.example.com/a">Shop</a>';

  it("turns proposals into schema-valid findings and patches with stable ids", () => {
    const r = runChecks(ctxFor(html), [flagFirstLink]);
    expect(r.findings).toHaveLength(1);
    const f = r.findings[0]!;
    expect(FindingSchema.safeParse(f).success).toBe(true);
    expect(f).toMatchObject({
      ruleId: "LINK-006",
      category: "link",
      severity: "warning",
      source: "rule",
      status: "open",
    });
    expect(html.slice(f.span.start, f.span.end)).toBe("https://www.example.com/a");
    expect(r.patches).toHaveLength(1);
    const p = r.patches[0]!;
    expect(PatchSchema.safeParse(p).success).toBe(true);
    expect(p).toMatchObject({ findingId: f.id, origin: "rule", state: "proposed", expected: "" });
    expect(f.patchIds).toEqual([p.id]);
  });

  it("is deterministic: the same input gives deep-equal output", () => {
    expect(runChecks(ctxFor(html), [flagFirstLink])).toEqual(
      runChecks(ctxFor(html), [flagFirstLink]),
    );
  });

  it("keeps a finding's id when unrelated text elsewhere changes length", () => {
    const a = runChecks(ctxFor(html), [flagFirstLink]).findings[0]!;
    const b = runChecks(ctxFor(html + "<p>more</p>"), [flagFirstLink]).findings[0]!;
    expect(b.id).toBe(a.id);
  });

  it("isolates a crashing check: others still run and an info finding names the failure", () => {
    const boom: Check = {
      name: "boom",
      run() {
        throw new Error("kaput");
      },
    };
    const r = runChecks(ctxFor(html), [boom, flagFirstLink]);
    expect(r.findings.map((f) => f.ruleId).sort()).toEqual(["CHECK-FAILED", "LINK-006"]);
    const failed = r.findings.find((f) => f.ruleId === "CHECK-FAILED")!;
    expect(failed.severity).toBe("info");
    expect(failed.evidence).toMatchObject({ check: "boom" });
  });

  it("drops a fix that would touch a protected region", () => {
    const withToken = '<a href="%%=RedirectTo(@u)=%%">x</a>';
    const check: Check = {
      name: "into-region",
      run(ctx) {
        const l = ctx.doc.links[0]!;
        return [
          propose("LINK-006", { start: l.href.valueStart, end: l.href.valueEnd }, "t", {
            fixes: [
              {
                start: l.href.valueStart + 3,
                end: l.href.valueStart + 6,
                replacement: "",
                reason: "r",
                risk: "low",
              },
            ],
          }),
        ];
      },
    };
    const r = runChecks(ctxFor(withToken), [check]);
    expect(r.findings).toHaveLength(1);
    expect(r.patches).toEqual([]);
    expect(r.findings[0]!.patchIds).toEqual([]);
  });

  it("proposes no fix at or after the start of an unclosed AMPscript block", () => {
    const doc =
      '<a href="https://www.example.com/a">x</a>\n%%[ IF @a == 1 THEN\n<a href="https://www.example.com/b">y</a>';
    const check: Check = {
      name: "every-link",
      run(ctx) {
        return ctx.doc.links.map((l) =>
          propose("LINK-006", { start: l.href.valueStart, end: l.href.valueEnd }, "t", {
            fixes: [
              {
                start: l.href.valueEnd,
                end: l.href.valueEnd,
                replacement: "?x=1",
                reason: "r",
                risk: "low",
              },
            ],
          }),
        );
      },
    };
    const r = runChecks(ctxFor(doc), [check]);
    expect(r.findings).toHaveLength(2);
    expect(r.patches).toHaveLength(1);
    expect(r.patches[0]!.start).toBeLessThan(doc.indexOf("%%["));
  });

  it("shares one patch between findings that propose the identical edit (no self-conflict)", () => {
    const html3 = '<a href="https://www.example.com/a">Shop</a>';
    const dup: Check = {
      name: "dup",
      run(ctx) {
        const l = ctx.doc.links[0]!;
        const fix = {
          start: l.href.valueEnd,
          end: l.href.valueEnd,
          replacement: "?x=1",
          reason: "r",
          risk: "low" as const,
        };
        return [
          propose("LINK-006", { start: l.href.valueStart, end: l.href.valueEnd }, "one", {
            fixes: [fix],
          }),
          propose("UTM-003", { start: l.href.valueStart, end: l.href.valueEnd }, "two", {
            fixes: [fix],
          }),
        ];
      },
    };
    const r = runChecks(ctxFor(html3), [dup]);
    expect(r.findings).toHaveLength(2);
    expect(r.patches).toHaveLength(1);
    expect(r.findings[0]!.patchIds).toEqual(r.findings[1]!.patchIds);
  });

  it("sorts findings by position then rule id regardless of check order", () => {
    const html2 =
      '<a href="https://www.example.com/a">a</a><a href="https://www.example.com/b">b</a>';
    const both: Check = {
      name: "both",
      run(ctx) {
        return [...ctx.doc.links]
          .reverse()
          .map((l) => propose("LINK-006", { start: l.href.valueStart, end: l.href.valueEnd }, "t"));
      },
    };
    const r = runChecks(ctxFor(html2), [both]);
    expect(r.findings.map((f) => f.span.start)).toEqual(
      [...r.findings.map((f) => f.span.start)].sort((x, y) => x - y),
    );
  });
});

describe("BrandConfigSchema", () => {
  it("accepts config/brands/example-brand.json", () => {
    const raw = JSON.parse(
      readFileSync(
        new URL("../../../../config/brands/example-brand.json", import.meta.url),
        "utf8",
      ),
    );
    const brand = BrandConfigSchema.parse(raw);
    expect(brand.utm.required).toEqual(["utm_source", "utm_medium", "utm_campaign"]);
    expect(brand.subject).toEqual({ warnAt: 50, blockAt: 70 });
  });

  it("applies the spec defaults when fields are omitted", () => {
    const b = BrandConfigSchema.parse({ brand: "x" });
    expect(b.subject).toEqual({ warnAt: 50, blockAt: 70 });
    expect(b.preheader.warnAt).toBe(100);
    expect(b.ownDomains).toEqual([]);
  });

  it("rejects an inverted subject limit", () => {
    expect(
      BrandConfigSchema.safeParse({ brand: "x", subject: { warnAt: 80, blockAt: 70 } }).success,
    ).toBe(false);
  });
});
