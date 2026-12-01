import { describe, expect, it } from "vitest";
import { createMemoryLinkCache } from "./cache.js";
import { createLinkChecker } from "./index.js";
import type { LinkResult } from "../schema/index.js";
import { TransportError, type Transport } from "./transport.js";

const res = (url: string): LinkResult => ({
  url,
  state: "ok",
  status: 200,
  chain: [],
  domainChanged: false,
  httpsDowngrade: false,
});

describe("createMemoryLinkCache", () => {
  it("returns a stored result until its time-to-live passes", () => {
    let now = 1000;
    const cache = createMemoryLinkCache({ now: () => now });
    cache.set("k", res("https://www.example.com/a"), 500);
    expect(cache.get("k")?.url).toBe("https://www.example.com/a");
    now = 1499;
    expect(cache.get("k")).toBeDefined();
    now = 1500;
    expect(cache.get("k")).toBeUndefined();
  });

  it("keeps separate caches separate (no shared module state)", () => {
    const a = createMemoryLinkCache();
    const b = createMemoryLinkCache();
    a.set("k", res("https://www.example.com/a"), 10_000);
    expect(b.get("k")).toBeUndefined();
  });
});

describe("createLinkChecker (the factory)", () => {
  const never: Transport = async () => {
    throw new TransportError("other", "should not be called");
  };

  it("off: makes no request and returns nothing", async () => {
    const c = createLinkChecker({ mode: "off", acknowledgeEgress: false }, { transport: never });
    expect(c.mode).toBe("off");
    expect(await c.check([{ url: "https://www.example.com/a", checkWww: false }])).toEqual([]);
  });

  it("recorded: answers from the supplied results and needs them", async () => {
    const c = createLinkChecker(
      { mode: "recorded", acknowledgeEgress: false },
      { recorded: [res("https://www.example.com/a")] },
    );
    expect(c.mode).toBe("recorded");
    expect((await c.check([{ url: "https://www.example.com/a", checkWww: false }])).length).toBe(1);
    expect(() => createLinkChecker({ mode: "recorded", acknowledgeEgress: false }, {})).toThrow(
      /recorded/i,
    );
  });

  it("recorded: rejects a malformed recording", () => {
    expect(() =>
      createLinkChecker(
        { mode: "recorded", acknowledgeEgress: false },
        { recorded: [{ nope: true }] as never },
      ),
    ).toThrow();
  });

  it("live: refuses to start without the explicit egress acknowledgement", () => {
    expect(() => createLinkChecker({ mode: "live", acknowledgeEgress: false })).toThrow(
      /acknowledge/i,
    );
  });

  it("live: starts when acknowledged", () => {
    expect(
      createLinkChecker({ mode: "live", acknowledgeEgress: true }, { transport: never }).mode,
    ).toBe("live");
  });
});
