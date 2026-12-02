import { describe, expect, it } from "vitest";
import { BrandConfigSchema, defaultBrand } from "../config/brand.js";
import { parse } from "../parser/parse.js";
import { sfmcProfile } from "../profiles/sfmc.js";
import { allChecks } from "./index.js";
import { phraseRegex } from "./helpers.js";
import { runChecks } from "./run.js";
import { analyzeForTest, withRule } from "./testing.js";

/** Regression tests for the independent Phase 2 review. */

describe("a locked rule stays enforced even when a brand object skips the schema", () => {
  it("ignores an attempt to disable or lower the unsubscribe check", () => {
    const html = "<p>Hello there, no way to leave.</p>";
    const brand = {
      ...defaultBrand,
      rules: { disabled: ["CMP-001", "CMP-002"], downgrade: { "CMP-001": "info" as const } },
    };
    const run = runChecks(
      { doc: parse(html, sfmcProfile), profile: sfmcProfile, brand, links: new Map() },
      allChecks,
    );
    const cmp1 = run.findings.filter((f) => f.ruleId === "CMP-001");
    expect(cmp1).toHaveLength(1);
    expect(cmp1[0]!.severity).toBe("blocker");
    expect(run.findings.some((f) => f.ruleId === "CMP-002")).toBe(false); // an unlocked rule is still honoured
  });
});

describe("the www link rule is locked at the source too", () => {
  it("ignores an attempt to disable or lower LINK-002 from a raw brand object", () => {
    const html = '<p><a href="https://example.com/x">x</a></p>';
    const brand = {
      ...defaultBrand,
      rules: { disabled: ["LINK-002"], downgrade: { "LINK-001": "warning" as const } },
    };
    const links = new Map([
      [
        "https://example.com/x",
        {
          url: "https://example.com/x",
          state: "ok" as const,
          chain: [],
          domainChanged: false,
          httpsDowngrade: false,
        },
      ],
    ]);
    const run = runChecks(
      { doc: parse(html, sfmcProfile), profile: sfmcProfile, brand, links },
      allChecks,
    );
    const www = run.findings.filter((f) => f.ruleId === "LINK-001" || f.ruleId === "LINK-002");
    expect(www.length).toBeGreaterThan(0);
    expect(www.every((f) => f.severity !== "info")).toBe(true);
  });
});

describe("phraseRegex", () => {
  it("never matches anything for an empty or blank phrase", () => {
    for (const p of ["", "   ", "\t\n"]) {
      expect("some text here".match(phraseRegex(p)), JSON.stringify(p)).toBeNull();
    }
  });

  it("matches whole words and phrases, in any case, and treats symbols literally", () => {
    expect("A Flash Sale today".match(phraseRegex("flash sale"))?.[0]).toBe("Flash Sale");
    expect("flashsale".match(phraseRegex("flash sale"))).toBeNull();
    expect("50% off (today)".match(phraseRegex("(today)"))?.[0]).toBe("(today)");
    expect("a.b".match(phraseRegex("a.b"))?.[0]).toBe("a.b");
    expect("axb".match(phraseRegex("a.b"))).toBeNull(); // the dot is a dot, not "any character"
    expect("[client name] here".match(phraseRegex("[client name]"))?.[0]).toBe("[client name]");
  });

  it("respects word edges for letters outside ASCII too", () => {
    expect("Notre école est ouverte".match(phraseRegex("école"))?.[0]).toBe("école");
    expect("les écoles sont fermées".match(phraseRegex("école"))).toBeNull();
    expect("préécole".match(phraseRegex("école"))).toBeNull();
  });
});

describe("A11Y-005: a background set by the old background attribute", () => {
  const find = (html: string) => withRule(analyzeForTest(html).findings, "A11Y-005");
  it("is treated as unknown (it is usually an image), so white text on it is not judged against a pale ancestor", () => {
    expect(
      find(
        '<table bgcolor="#ffffff"><tr><td background="https://www.example.com/hero.jpg" style="color:#ffffff">Hero text</td></tr></table>',
      ),
    ).toEqual([]);
    expect(
      find('<table bgcolor="#ffffff"><tr><td style="color:#ffffff">Hero text</td></tr></table>'),
    ).toHaveLength(1);
  });
});

describe("SPAM-002 wording and the unsubscribe link", () => {
  const KB = 1024;
  const body = (unsub: string, kb: number): string => {
    const base = `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body><p>Hello there</p>${unsub}</body></html>`;
    const pad = kb * KB - new TextEncoder().encode(base).length - 8;
    return base.replace("</body>", `<!--${"x".repeat(pad)}--></body>`);
  };
  const sizing = (html: string) => withRule(analyzeForTest(html).findings, "SPAM-002");

  it("does not promise that an unsubscribe link before the cut survives (Gmail counts the whole message)", () => {
    const [f] = sizing(body('<p><a href="%%unsub_center_url%%">Unsubscribe</a></p>', 110));
    expect(f!.message).toMatch(/should stay/i);
    expect(f!.message).not.toMatch(/so it stays/i);
  });

  it("does not count an unsubscribe link that only an Outlook conditional comment contains", () => {
    const html = body(
      '<!--[if mso]><a href="https://www.example.com/u">Unsubscribe</a><![endif]-->',
      110,
    );
    const [f] = sizing(html);
    expect(f!.evidence).not.toHaveProperty("unsubscribeClipped");
  });

  it("says 'image' for one embedded image and 'images' for several", () => {
    const img = (kb: number) =>
      `<img src="data:image/png;base64,${"A".repeat(kb * KB)}" alt="Logo">`;
    const one = sizing(body(img(12), 110))[0]!;
    expect(one.message).toMatch(/embedded image takes up/i);
    const two = sizing(body(img(12) + img(12), 110))[0]!;
    expect(two.message).toMatch(/embedded images take up/i);
  });
});

describe("leftover-text with a long brand phrase list", () => {
  it("builds its patterns once, however many text blocks there are", () => {
    const phrases = Array.from({ length: 100 }, (_, i) => `placeholder number ${i}`);
    const brand = BrandConfigSchema.parse({
      brand: "b",
      content: { extraLeftoverPhrases: phrases },
    });
    const html = `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${"<b>x</b>".repeat(30_000)}</body></html>`;
    const started = Date.now();
    analyzeForTest(html, { brand });
    expect(Date.now() - started).toBeLessThan(4000);
  });
});
