import { describe, expect, it } from "vitest";
import { RULE_IDS } from "./catalog.js";
import { analyzeForTest } from "./testing.js";
import type { LinkResult } from "../schema/index.js";

/**
 * Definition of done (SPEC section 21): every rule ID in section 8 has at least one failing and
 * one passing unit test. This table is that proof in one place; the per-family test files hold
 * the detailed edge cases. A rule id missing from this table fails the first test.
 */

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

interface Opts {
  subject?: string;
  preheader?: string;
  links?: LinkResult[];
  brand?: Record<string, unknown>;
}
interface Row {
  id: string;
  fail: [string, Opts?];
  pass: [string, Opts?];
}

const UTM_BRAND = {
  brand: "t",
  ownDomains: ["example.com"],
  utm: {
    required: ["utm_source", "utm_medium", "utm_campaign"],
    campaignPattern: "^[a-z0-9_]+$",
    allowlist: [],
  },
};
const U = "utm_source=email&utm_medium=newsletter&utm_campaign=spring";
const ownBrand = { brand: "t", ownDomains: ["example.com"] };

const rows: Row[] = [
  {
    id: "LINK-001",
    fail: [
      shell(a("https://example.net/sale")),
      { links: [res("https://example.net/sale", { state: "broken", status: 404 })] },
    ],
    pass: [shell(a("https://www.example.net/sale"))],
  },
  {
    id: "LINK-002",
    fail: [shell(a("https://example.net/sale")), { links: [res("https://example.net/sale")] }],
    pass: [shell(a("https://www.example.net/sale"))],
  },
  { id: "LINK-003", fail: [shell(a(""))], pass: [shell(a("https://www.example.com/x"))] },
  {
    id: "LINK-004",
    fail: [shell(a("http://www.example.com/x"))],
    pass: [shell(a("https://www.example.com/x"))],
  },
  {
    id: "LINK-005",
    fail: [shell(a("https://staging.example.com/x"))],
    pass: [shell(a("https://shop.example.com/x"))],
  },
  {
    id: "LINK-006",
    fail: [shell(a("https://www.example.com/x "))],
    pass: [shell(a("https://www.example.com/x"))],
  },
  {
    id: "LINK-007",
    fail: [shell(a("https://bit.ly/abc"))],
    pass: [shell(a("https://www.example.com/x")), { brand: ownBrand }],
  },
  {
    id: "LINK-008",
    fail: [shell(a("https://www.other.net/x", "www.example.com/deal"))],
    pass: [shell(a("https://www.example.com/x", "www.example.com/deal"))],
  },
  {
    id: "LINK-009",
    fail: [
      shell(a("https://www.example.com/x")),
      { links: [res("https://www.example.com/x", { state: "broken", status: 404 })] },
    ],
    pass: [shell(a("https://www.example.com/x")), { links: [res("https://www.example.com/x")] }],
  },
  {
    id: "LINK-010",
    fail: [
      shell(a("https://www.example.com/x")),
      {
        links: [
          res("https://www.example.com/x", {
            state: "ok-redirect",
            domainChanged: true,
            chain: ["https://www.example.net/y"],
          }),
        ],
      },
    ],
    pass: [shell(a("https://www.example.com/x")), { links: [res("https://www.example.com/x")] }],
  },
  {
    id: "LINK-011",
    fail: [
      shell(a("https://www.example.com/x")),
      {
        links: [
          res("https://www.example.com/x", { landing: { title: "Not found", soft404: true } }),
        ],
      },
    ],
    pass: [
      shell(a("https://www.example.com/x")),
      { links: [res("https://www.example.com/x", { landing: { title: "Sale", soft404: false } })] },
    ],
  },
  {
    id: "LINK-012",
    fail: [
      shell(a("https://www.example.com/x")),
      {
        links: [
          res("https://www.example.com/x", {
            state: "unverified",
            unverifiedReason: "bot-protection",
          }),
        ],
      },
    ],
    pass: [shell(a("https://www.example.com/x")), { links: [res("https://www.example.com/x")] }],
  },
  {
    id: "UTM-001",
    fail: [shell(a("https://www.example.com/x")), { brand: UTM_BRAND }],
    pass: [shell(a(`https://www.example.com/x?${U}`)), { brand: UTM_BRAND }],
  },
  {
    id: "UTM-002",
    fail: [
      shell(
        a(`https://www.example.com/a?${U}`) +
          a(`https://www.example.com/b?${U}`) +
          a("https://www.example.com/c?utm_source=email&utm_medium=newsletter&utm_campaign=other"),
      ),
      { brand: UTM_BRAND },
    ],
    pass: [
      shell(a(`https://www.example.com/a?${U}`) + a(`https://www.example.com/b?${U}`)),
      { brand: UTM_BRAND },
    ],
  },
  {
    id: "UTM-003",
    fail: [
      shell(
        a("https://www.example.com/a?utm_source=email&utm_medium=newsletter&utm_campaign=Spring"),
      ),
      { brand: UTM_BRAND },
    ],
    pass: [shell(a(`https://www.example.com/a?${U}`)), { brand: UTM_BRAND }],
  },
  {
    id: "TOK-001",
    fail: [shell("<p>Hi %%FirstName%%</p>")],
    pass: [shell('<p>Hi %%=IIF(Empty(@n),"friend",@n)=%%</p>')],
  },
  {
    id: "TOK-002",
    fail: [shell("<p>x</p>\n%%[ SET @a = 1\n<p>y</p>")],
    pass: [shell("%%[ SET @a = 1 ]%%<p>y</p>")],
  },
  {
    id: "SUBJ-001",
    fail: [shell("<p>x</p>"), { subject: "a".repeat(60) }],
    pass: [shell("<p>x</p>"), { subject: "a".repeat(40) }],
  },
  {
    id: "SUBJ-002",
    fail: [shell("<p>x</p>"), { subject: "a".repeat(80) }],
    pass: [shell("<p>x</p>"), { subject: "a".repeat(60) }],
  },
  {
    id: "SUBJ-003",
    fail: [shell("<p>x</p>"), { subject: "Big news!!" }],
    pass: [shell("<p>x</p>"), { subject: "Big news today" }],
  },
  {
    id: "PRE-001",
    fail: [
      shell("<p>x</p>"),
      { subject: "Spring sale starts now", preheader: "Spring sale starts now" },
    ],
    pass: [
      shell("<p>x</p>"),
      { subject: "Spring sale starts now", preheader: "Free shipping on every order" },
    ],
  },
  {
    id: "IMG-001",
    fail: [shell('<img src="https://www.example.com/hero.jpg" width="600" height="300">')],
    pass: [
      shell(
        '<img src="https://www.example.com/hero.jpg" width="600" height="300" alt="Red running shoes">',
      ),
    ],
  },
  {
    id: "IMG-002",
    fail: [shell('<img src="https://www.example.com/a.jpg" width="600" alt="IMG_2041.jpg">')],
    pass: [shell('<img src="https://www.example.com/a.jpg" width="600" alt="Red running shoes">')],
  },
  {
    id: "CMP-001",
    fail: [`<html lang="en"><body><p>100 Sample Street, Examplecity, EX 12345</p></body></html>`],
    pass: [shell("<p>x</p>")],
  },
  {
    id: "CMP-002",
    fail: [`<html lang="en"><body><a href="%%unsub_center_url%%">Unsubscribe</a></body></html>`],
    pass: [shell("<p>x</p>")],
  },
  {
    id: "TXT-001",
    fail: [shell("<p>Lorem ipsum dolor</p>")],
    pass: [shell("<p>Real copy here</p>")],
  },
  {
    id: "CONS-001", // Phase 3: not in SPEC section 8
    fail: [shell("<p>Enjoy 20% off your first order</p>"), { preheader: "Save 30% today" }],
    pass: [shell("<p>Enjoy 30% off your first order</p>"), { preheader: "Save 30% today" }],
  },
  {
    id: "CONS-002", // Phase 3: not in SPEC section 8
    fail: [shell("<p>Join us Saturday, March 14, 2025</p>")],
    pass: [shell("<p>Join us Friday, March 14, 2025</p>")],
  },
  {
    id: "A11Y-001",
    fail: [FOOT.replace(/^/, "<html><body>") + "</body></html>"],
    pass: [shell("<p>x</p>")],
  },
  {
    id: "A11Y-002",
    fail: [shell(a("https://www.example.com/x", "Click here"))],
    pass: [shell(a("https://www.example.com/x", "Shop the spring collection"))],
  },
  { id: "A11Y-003", fail: [shell("<h1>A</h1><h3>B</h3>")], pass: [shell("<h1>A</h1><h2>B</h2>")] },
  {
    id: "A11Y-004",
    fail: [shell("<table><tr><td>x</td></tr></table>")],
    pass: [shell('<table role="presentation"><tr><td>x</td></tr></table>')],
  },
  {
    id: "A11Y-005",
    fail: [
      shell('<div style="background-color:#ffffff"><p style="color:#aaaaaa">Pale text</p></div>'),
    ],
    pass: [
      shell('<div style="background-color:#ffffff"><p style="color:#222222">Dark text</p></div>'),
    ],
  },
  {
    id: "SPAM-001",
    fail: [shell("<p>ACT NOW and win</p>")],
    pass: [shell("<p>Thanks for being a customer</p>")],
  },
  {
    id: "SPAM-002",
    fail: [shell(`<p>${"a".repeat(95 * 1024)}</p>`)],
    pass: [shell("<p>small</p>")],
  },
];

const count = (id: string, html: string, o: Opts = {}): number => {
  const { subject, preheader, links, brand } = o;
  const r = analyzeForTest(html, {
    ...(subject !== undefined ? { subject } : {}),
    ...(preheader !== undefined ? { preheader } : {}),
    ...(links ? { links } : {}),
    brand: brand ?? ownBrand,
  });
  return r.findings.filter((f) => f.ruleId === id).length;
};

describe("rule coverage (definition of done)", () => {
  it("has a failing and a passing case for every rule id in SPEC section 8", () => {
    expect(rows.map((r) => r.id).sort()).toEqual([...RULE_IDS].sort());
    expect(RULE_IDS).toHaveLength(35); // the 33 of SPEC section 8 plus CONS-001 and CONS-002 (Phase 3)
  });

  for (const row of rows) {
    it(`${row.id}: the failing case is flagged`, () => {
      expect(count(row.id, ...row.fail)).toBeGreaterThan(0);
    });
    it(`${row.id}: the passing case is not flagged`, () => {
      expect(count(row.id, ...row.pass)).toBe(0);
    });
  }
});
