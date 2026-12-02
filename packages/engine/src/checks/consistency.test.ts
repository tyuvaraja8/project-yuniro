import { describe, expect, it } from "vitest";
import { analyze } from "../analyze.js";
import { BrandConfigSchema } from "../config/brand.js";

const page = (body: string): string =>
  `<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>${body}<p><a href="%%unsub_center_url%%">Unsubscribe</a> 1 Sample Street, Springfield 12345</p></body></html>`;

const run = (
  html: string,
  extra: {
    subject?: string;
    preheader?: string;
    brand?: ReturnType<typeof BrandConfigSchema.parse>;
  } = {},
) => analyze({ html, links: [], ...extra });
const cons = (r: ReturnType<typeof run>, rule: string) =>
  r.findings.filter((f) => f.ruleId === rule && f.status === "open");

describe("CONS-001: the offer must say the same thing everywhere", () => {
  it("flags a preheader offer that the body contradicts", () => {
    const r = run(page("<p>Enjoy 20% off your first order.</p>"), { preheader: "Save 30% today" });
    const [f] = cons(r, "CONS-001");
    expect(f).toBeDefined();
    expect(f!.severity).toBe("warning");
    expect(f!.message).toMatch(/30%/);
    expect(f!.message).toMatch(/20%/);
    expect(f!.evidence).toMatchObject({ field: "preheader" });
  });

  it("flags a subject offer the body contradicts, and a body number above an 'up to' limit", () => {
    expect(
      cons(
        run(page("<p>Get 15% off all shoes.</p>"), { subject: "20% off everything" }),
        "CONS-001",
      ),
    ).toHaveLength(1);
    expect(
      cons(
        run(page("<p>Save 30% on jackets.</p>"), { subject: "Save up to 20% this week" }),
        "CONS-001",
      ),
    ).toHaveLength(1);
  });

  it("says nothing when they agree, when a body offer is within an 'up to' limit, or when the body repeats the number among others", () => {
    expect(
      cons(run(page("<p>Take 30% off today.</p>"), { subject: "30% off today" }), "CONS-001"),
    ).toEqual([]);
    expect(
      cons(
        run(page("<p>Enjoy 15% off your first order.</p>"), {
          preheader: "Save up to 30% this weekend",
        }),
        "CONS-001",
      ),
    ).toEqual([]);
    expect(
      cons(
        run(page("<p>Get 30% off jackets and 15% off hats.</p>"), { subject: "30% off jackets" }),
        "CONS-001",
      ),
    ).toEqual([]);
  });

  it("is not provided, not a problem, when there is no subject or preheader, or no offer in either", () => {
    expect(cons(run(page("<p>Enjoy 20% off.</p>")), "CONS-001")).toEqual([]);
    expect(
      cons(
        run(page("<p>Enjoy 20% off.</p>"), {
          subject: "Your spring picks",
          preheader: "Three items for you",
        }),
        "CONS-001",
      ),
    ).toEqual([]);
  });

  it("ignores percentages that are not offers", () => {
    const r = run(page("<p>Made of 100% cotton. Only 5% of customers return items.</p>"), {
      subject: "Save 20% on cotton tees",
    });
    expect(
      cons(r, "CONS-001")
        .map((f) => f.message)
        .join(" "),
    ).not.toMatch(/100%|5%/);
  });

  it("stays quiet when the body's number comes from personalization it can not read", () => {
    const html = page('<p>You save %%[ SET @r = "30" ]%%%%=v(@r)=%%% on everything.</p>');
    expect(cons(run(html, { subject: "Save 20% today" }), "CONS-001")).toEqual([]);
  });

  it("does not read numbers inside AMPscript or markup attributes", () => {
    const html = page(
      '<p style="width:50%">Hello</p>%%[ SET @x = "Take 10% off" ]%%<p>Enjoy 20% off.</p>',
    );
    expect(cons(run(html, { subject: "20% off" }), "CONS-001")).toEqual([]);
  });

  it("can be switched off or lowered by a brand, like any rule", () => {
    const brand = BrandConfigSchema.parse({ brand: "b", rules: { disabled: ["CONS-001"] } });
    expect(
      cons(run(page("<p>Enjoy 20% off.</p>"), { subject: "Save 30%", brand }), "CONS-001"),
    ).toEqual([]);
    const lowered = BrandConfigSchema.parse({
      brand: "b",
      rules: { downgrade: { "CONS-001": "info" } },
    });
    expect(
      cons(
        run(page("<p>Enjoy 20% off.</p>"), { subject: "Save 30%", brand: lowered }),
        "CONS-001",
      )[0]?.severity,
    ).toBe("info");
  });
});

describe("CONS-002: a weekday must match its date", () => {
  it("flags a body date whose weekday is wrong, naming the right one", () => {
    const html = page("<p>Join us Saturday, March 14, 2025 at noon.</p>");
    const [f] = cons(run(html), "CONS-002");
    expect(f).toBeDefined();
    expect(f!.severity).toBe("warning");
    expect(f!.message).toMatch(/Friday/);
    expect(html.slice(f!.span.start, f!.span.end)).toContain("Saturday, March 14, 2025");
  });

  it("accepts a correct date, in full, abbreviated, and with an ordinal", () => {
    for (const text of [
      "Friday, March 14, 2025",
      "Fri, Mar 14, 2025",
      "Friday, March 14th, 2025",
      "Friday March 14 2025",
    ]) {
      expect(cons(run(page(`<p>See you ${text}.</p>`)), "CONS-002"), text).toEqual([]);
    }
  });

  it("checks the subject and the preheader too, anchored on the field", () => {
    const r = run(page("<p>Hi</p>"), {
      subject: "Sale ends Sunday, March 14, 2025",
      preheader: "Monday, March 14, 2025 only",
    });
    const fields = cons(r, "CONS-002")
      .map((f) => f.evidence?.field)
      .sort();
    expect(fields).toEqual(["preheader", "subject"]);
  });

  it("can not judge a date with no year, or one that does not exist, so it says nothing", () => {
    expect(cons(run(page("<p>Join us Saturday, March 14 at noon.</p>")), "CONS-002")).toEqual([]);
    expect(cons(run(page("<p>Join us Friday, February 30, 2025.</p>")), "CONS-002")).toEqual([]);
  });

  it("reports each wrong date once and ignores dates in code", () => {
    const html = page(
      '<p>Mon, Jan 6, 2025 and Tue, Jan 6, 2025.</p>%%[ SET @d = "Wed, Jan 6, 2025" ]%%',
    );
    expect(cons(run(html), "CONS-002")).toHaveLength(1); // Mon is right for Jan 6, 2025, Tue is wrong
  });

  it("is deterministic and anchors every body finding on text that is really in the email", () => {
    const html = page(
      "<p>Saturday, March 14, 2025 and Sunday, April 20, 2025 and Wednesday, May 5, 2025.</p>",
    );
    const a = run(html);
    const b = run(html);
    expect(JSON.stringify(cons(a, "CONS-002"))).toBe(JSON.stringify(cons(b, "CONS-002")));
    for (const f of cons(a, "CONS-002"))
      expect(html.slice(f.span.start, f.span.end)).toMatch(/\d{4}/);
  });
});
