import { describe, expect, it } from "vitest";
import { LinkCheckRequestSchema, LinkResultSchema, type LinkResult } from "../schema/index.js";
import { analyzeForTest, withRule } from "./testing.js";

const url = "https://www.example.com/x";
const res = (reason: string): LinkResult =>
  LinkResultSchema.parse({
    url,
    state: "unverified",
    chain: [],
    domainChanged: false,
    httpsDowngrade: false,
    unverifiedReason: reason,
  });

describe("every unverified reason is an info finding with a plain message, never a blocker", () => {
  for (const reason of ["bot-protection", "timeout", "no-connection", "blocked"]) {
    it(reason, () => {
      const html = `<a href="${url}">Shop</a>`;
      const f = withRule(analyzeForTest(html, { links: [res(reason)] }).findings, "LINK-012");
      expect(f).toHaveLength(1);
      expect(f[0]!.severity).toBe("info");
      expect(f[0]!.evidence).toMatchObject({ reason });
      expect(f[0]!.message.length).toBeGreaterThan(20);
    });
  }

  it("uses a different message for each kind of reason", () => {
    const html = `<a href="${url}">Shop</a>`;
    const msg = (reason: string) =>
      withRule(analyzeForTest(html, { links: [res(reason)] }).findings, "LINK-012")[0]!.message;
    expect(new Set(["bot-protection", "timeout", "no-connection", "blocked"].map(msg)).size).toBe(
      4,
    );
  });
});

describe("LinkCheckRequestSchema", () => {
  it("accepts a url with an optional www probe flag and rejects a non-http url", () => {
    expect(
      LinkCheckRequestSchema.safeParse({ url: "https://example.com/a", checkWww: true }).success,
    ).toBe(true);
    expect(LinkCheckRequestSchema.parse({ url: "https://example.com/a" }).checkWww).toBe(false);
    expect(LinkCheckRequestSchema.safeParse({ url: "ftp://example.com/a" }).success).toBe(false);
    expect(LinkCheckRequestSchema.safeParse({ url: "" }).success).toBe(false);
  });
});
