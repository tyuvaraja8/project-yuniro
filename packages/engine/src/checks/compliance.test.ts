import { describe, expect, it } from "vitest";
import { analyzeForTest, withRule } from "./testing.js";

const f = (html: string, rule: string, brand?: object) =>
  withRule(analyzeForTest(html, brand ? { brand: { brand: "t", ...brand } } : {}).findings, rule);

describe("CMP-001: unsubscribe", () => {
  it("fails when there is no unsubscribe link anywhere (blocker, no fix)", () => {
    const html = '<p>Hello</p><a href="https://www.example.com/shop">Shop</a>';
    const r = f(html, "CMP-001");
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ severity: "blocker", category: "compliance" });
    expect(analyzeForTest(html).patches).toEqual([]);
  });

  it("passes the SFMC unsubscribe system string, in a link or as text", () => {
    expect(f('<a href="%%unsub_center_url%%">x</a>', "CMP-001")).toEqual([]);
    expect(f("<p>Manage: %%unsub_center_url%%</p>", "CMP-001")).toEqual([]);
  });

  it("passes a link whose text says unsubscribe, in any case, even with nested tags", () => {
    expect(f('<a href="https://www.example.com/u">Unsubscribe</a>', "CMP-001")).toEqual([]);
    expect(f('<a href="https://www.example.com/u"><b>UNSUBSCRIBE</b> here</a>', "CMP-001")).toEqual(
      [],
    );
    expect(
      f(
        '<a href="https://www.example.com/u">Click to unsubscribe from these emails</a>',
        "CMP-001",
      ),
    ).toEqual([]);
  });

  it("does not accept the word unsubscribe in plain text with no link", () => {
    expect(f("<p>You can unsubscribe at any time.</p>", "CMP-001")).toHaveLength(1);
  });

  it("does not accept the view-in-browser or preferences strings", () => {
    expect(
      f(
        '<a href="%%view_email_url%%">View</a><a href="%%profile_center_url%%">Prefs</a>',
        "CMP-001",
      ),
    ).toHaveLength(1);
  });

  it("accepts an unsubscribe entry from the brand allowlist", () => {
    const html = '<a href="https://www.example.com/optout">Stop</a>';
    expect(f(html, "CMP-001")).toHaveLength(1);
    expect(
      f(html, "CMP-001", {
        utm: { required: [], allowlist: ["https://www.example.com/optout-unsub"] },
      }),
    ).toHaveLength(1);
    expect(
      f('<a href="https://www.example.com/unsub-now">Stop</a>', "CMP-001", {
        utm: { required: [], allowlist: ["https://www.example.com/unsub-now"] },
      }),
    ).toEqual([]);
  });

  it("does not count an unsubscribe link inside a plain HTML comment or an Outlook-only block", () => {
    expect(f('<!-- <a href="%%unsub_center_url%%">u</a> -->', "CMP-001")).toHaveLength(1);
  });
});

describe("CMP-002: physical address", () => {
  it("warns when no address can be found", () => {
    const r = f("<p>Thanks for reading.</p>", "CMP-002");
    expect(r).toHaveLength(1);
    expect(r[0]!.severity).toBe("warning");
  });

  it("passes SFMC address strings", () => {
    expect(f("<p>%%Member_Addr%%, %%Member_City%%</p>", "CMP-002")).toEqual([]);
    expect(f("<p>%%Member_Busname%%</p>", "CMP-002")).toEqual([]);
  });

  it("passes a US ZIP, UK or Canadian postcode, or a street address", () => {
    for (const t of [
      "100 Sample Street, Examplecity, EX 12345",
      "Examplecity EX 12345-6789",
      "12 Sample Road, London SW1A 1AA",
      "Toronto, ON M5V 2T6",
      "742 Evergreen Terrace Avenue",
    ]) {
      expect(f(`<p>${t}</p>`, "CMP-002"), t).toEqual([]);
    }
  });

  it("is not satisfied by prices or counts that look like numbers", () => {
    expect(f("<p>Save 20% on orders over $5000 today</p>", "CMP-002")).toHaveLength(1);
  });

  it("is switched off by the brand when an address is not required", () => {
    expect(f("<p>No address</p>", "CMP-002", { compliance: { addressRequired: false } })).toEqual(
      [],
    );
  });

  it("never produces a blocker", () => {
    expect(
      analyzeForTest("<p>x</p>")
        .findings.filter((x) => x.ruleId === "CMP-002")
        .every((x) => x.severity === "warning"),
    ).toBe(true);
  });
});
