import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { LinkResult } from "../schema/index.js";
import { createOffChecker, createRecordedChecker, parseRecordedResults } from "./recorded.js";

const res = (url: string, extra: Partial<LinkResult> = {}): LinkResult => ({
  url,
  state: "ok",
  status: 200,
  chain: [],
  domainChanged: false,
  httpsDowngrade: false,
  ...extra,
});

describe("off mode", () => {
  it("returns no results and never calls back", async () => {
    const seen: LinkResult[] = [];
    const checker = createOffChecker();
    expect(checker.mode).toBe("off");
    const out = await checker.check([{ url: "https://www.example.com/a", checkWww: false }], {
      onResult: (r) => seen.push(r),
    });
    expect(out).toEqual([]);
    expect(seen).toEqual([]);
  });
});

describe("recorded mode", () => {
  const recorded = [
    res("https://www.example.com/a"),
    res("https://www.example.com/b", { state: "broken", status: 404 }),
    res("https://example.com/c?x=1&y=2"),
  ];

  it("returns the recorded result for each requested url, in request order", async () => {
    const checker = createRecordedChecker(recorded);
    expect(checker.mode).toBe("recorded");
    const out = await checker.check([
      { url: "https://www.example.com/b", checkWww: false },
      { url: "https://www.example.com/a", checkWww: false },
    ]);
    expect(out.map((r) => r.url)).toEqual([
      "https://www.example.com/b",
      "https://www.example.com/a",
    ]);
    expect(out[0]!.state).toBe("broken");
  });

  it("leaves out urls that were never recorded (they stay 'not checked')", async () => {
    const out = await createRecordedChecker(recorded).check([
      { url: "https://www.example.com/zzz", checkWww: false },
    ]);
    expect(out).toEqual([]);
  });

  it("matches a url whose entities are encoded in the recording", async () => {
    const checker = createRecordedChecker([res("https://example.com/c?x=1&amp;y=2")]);
    const out = await checker.check([{ url: "https://example.com/c?x=1&y=2", checkWww: false }]);
    expect(out).toHaveLength(1);
  });

  it("reports each result through onResult and returns each url once", async () => {
    const seen: string[] = [];
    const out = await createRecordedChecker(recorded).check(
      [
        { url: "https://www.example.com/a", checkWww: false },
        { url: "https://www.example.com/a", checkWww: true },
      ],
      { onResult: (r) => seen.push(r.url) },
    );
    expect(out).toHaveLength(1);
    expect(seen).toEqual(["https://www.example.com/a"]);
  });

  it("does not touch the network", async () => {
    // the module has no network imports; this documents the contract with the egress test
    await createRecordedChecker(recorded).check([
      { url: "https://www.example.com/a", checkWww: false },
    ]);
  });
});

describe("parseRecordedResults", () => {
  it("accepts the broken sample's recorded results file", () => {
    const raw = JSON.parse(
      readFileSync(
        new URL("../../../../fixtures/emails/broken-sample.links.json", import.meta.url),
        "utf8",
      ),
    );
    const results = parseRecordedResults(raw);
    expect(results.length).toBeGreaterThan(10);
    expect(results.some((r) => r.state === "unverified")).toBe(true);
  });

  it("rejects anything that is not a list of link results, with a readable message", () => {
    expect(() => parseRecordedResults({})).toThrow(/link results/i);
    expect(() => parseRecordedResults([{ url: "https://x.example", state: "weird" }])).toThrow(
      /link result/i,
    );
    expect(() => parseRecordedResults("nope")).toThrow();
  });

  it("rejects duplicate urls so a recording is unambiguous", () => {
    expect(() =>
      parseRecordedResults([res("https://www.example.com/a"), res("https://www.example.com/a")]),
    ).toThrow(/duplicate/i);
  });
});
