import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { analyze, linkRequestsFor } from "./analyze.js";
import { BrandConfigSchema } from "./config/brand.js";
import { createLinkChecker } from "./network/index.js";
import { applyPatches } from "./patch/engine.js";
import { LinkResultSchema } from "./schema/index.js";
import { addOverride } from "./verdict/overrides.js";

/**
 * Runtime egress guard (NFR-07, AC-10). Every network primitive is replaced by one that throws
 * and records the attempt; the whole engine flow must complete without touching any of them.
 */

const attempts: string[] = [];
const blocked = (name: string) => () => {
  attempts.push(name);
  throw new Error(`EGRESS BLOCKED: ${name}`);
};

beforeEach(() => {
  attempts.length = 0;
  vi.stubGlobal("fetch", blocked("fetch"));
  vi.spyOn(net.Socket.prototype, "connect").mockImplementation(blocked("net.Socket.connect"));
  vi.spyOn(dns, "lookup").mockImplementation(blocked("dns.lookup") as never);
  vi.spyOn(dns.promises, "lookup").mockImplementation(blocked("dns.promises.lookup") as never);
  vi.spyOn(http, "request").mockImplementation(blocked("http.request") as never);
  vi.spyOn(https, "request").mockImplementation(blocked("https.request") as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const emails = new URL("../../../fixtures/emails/", import.meta.url);
const read = (f: string) => readFileSync(new URL(f, emails), "utf8");
const brand = BrandConfigSchema.parse(
  JSON.parse(
    readFileSync(new URL("../../../config/brands/example-brand.json", import.meta.url), "utf8"),
  ),
);

describe("the harness itself", () => {
  it("blocks fetch, sockets, dns and http so a leak would be caught", () => {
    expect(() => (globalThis as unknown as { fetch: () => unknown }).fetch()).toThrow(/EGRESS/);
    expect(() => new net.Socket().connect(80, "127.0.0.1")).toThrow(/EGRESS/);
    expect(() => dns.lookup("example.com", () => {})).toThrow(/EGRESS/);
    expect(() => http.request("http://127.0.0.1/")).toThrow(/EGRESS/);
    expect(attempts.length).toBe(4);
  });
});

describe("analyzing an email makes no network call", () => {
  for (const name of [
    "broken-sample",
    "clean-01-www-links",
    "clean-02-ampscript-fallbacks",
    "clean-03-minimal",
  ]) {
    it(`${name}: analyze, fix, override and re-run`, () => {
      attempts.length = 0;
      const html = read(`${name}.html`);
      const links = (JSON.parse(read(`${name}.links.json`)) as unknown[]).map((l) =>
        LinkResultSchema.parse(l),
      );
      const subject = read(`${name}.subject.txt`).trim();
      const preheader = read(`${name}.preheader.txt`).trim();

      const first = analyze({ html, brand, links, subject, preheader });
      const applied = applyPatches(
        first.state,
        first.patches.map((p) => p.id),
      );
      const overrides = first.ranked
        .slice(0, 1)
        .map((r) => addOverride([], r.finding.id, "approved", "2026-12-01T00:00:00Z")[0]!);
      const second = analyze(
        { html, brand, links, subject, preheader },
        { state: applied.state, overrides, previousFindings: first.findings },
      );

      expect(second.currentHtml.length).toBeGreaterThan(0);
      expect(attempts).toEqual([]);
    });
  }

  it("also makes no call when link checking is off (no link results at all)", () => {
    attempts.length = 0;
    const r = analyze({ html: read("broken-sample.html"), brand });
    expect(r.verdict.result).toBe("no-go");
    expect(attempts).toEqual([]);
  });
});

describe("the link checker modes that are allowed to run offline make no network call", () => {
  it("off: the whole pipeline (collect requests, check, analyze) touches nothing", async () => {
    attempts.length = 0;
    const html = read("broken-sample.html");
    const checker = createLinkChecker({ mode: "off", acknowledgeEgress: false });
    const links = await checker.check(linkRequestsFor({ html, brand }));
    expect(links).toEqual([]);
    analyze({ html, brand, links });
    expect(attempts).toEqual([]);
  });

  it("recorded: results come from the file and nothing touches the network", async () => {
    attempts.length = 0;
    const html = read("broken-sample.html");
    const raw = JSON.parse(read("broken-sample.links.json")) as unknown[];
    const checker = createLinkChecker(
      { mode: "recorded", acknowledgeEgress: false },
      { recorded: raw },
    );
    const links = await checker.check(linkRequestsFor({ html, brand }));
    expect(links.length).toBeGreaterThan(10);
    analyze({ html, brand, links });
    expect(attempts).toEqual([]);
  });

  it("live: merely creating the checker opens nothing (only check() would)", () => {
    attempts.length = 0;
    createLinkChecker({ mode: "live", acknowledgeEgress: true });
    expect(attempts).toEqual([]);
  });

  it("live without the acknowledgement refuses to start at all", () => {
    expect(() => createLinkChecker({ mode: "live", acknowledgeEgress: false })).toThrow(
      /acknowledge/i,
    );
  });
});
