import { describe, expect, it } from "vitest";
import { BrandConfigSchema, type LinkResult } from "@yuniro/engine";
import { createRecordedChecker } from "@yuniro/engine/network";
import { createAnalysisService } from "./service.js";
import { createMemoryStorage } from "./storage/memory.js";

/** AC-2: a 50-link email reaches a final verdict in under about 5 seconds (recorded results). */
describe("AC-2: a 50-link email", () => {
  const N = 60;
  const urls = Array.from({ length: N }, (_, i) => `https://www.example.com/products/item-${i}`);
  const html =
    "<html><head><title>Spring catalogue</title></head><body>" +
    urls.map((u, i) => `<p>Item ${i}: <a href="${u}">See item ${i}</a></p>`).join("\n") +
    '<p><a href="%%unsub_center_url%%">Unsubscribe</a></p></body></html>';
  const recorded: LinkResult[] = urls.map((url) => ({
    url,
    state: "ok",
    status: 200,
    chain: [],
    domainChanged: false,
    httpsDowngrade: false,
  }));

  it("finishes with a final verdict well inside five seconds, and reports every link", async () => {
    const service = createAnalysisService({
      storage: createMemoryStorage({ ttlMs: 60_000 }),
      checker: createRecordedChecker(recorded),
      brand: BrandConfigSchema.parse({ brand: "t" }),
    });
    const started = Date.now();
    const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
    await done;
    const wall = Date.now() - started;

    const events = (await service.events(id, 0)).map((e) => e.event);
    const complete = events.find((e) => e.type === "complete");
    expect(complete).toBeDefined();
    expect(wall).toBeLessThan(5000);
    expect(events.filter((e) => e.type === "link")).toHaveLength(N);

    const analysis = await service.get(id);
    expect(analysis.stages.verdict.state).toBe("done");
    expect(analysis.stages.links.progress).toEqual({ done: N, total: N });
    expect(analysis.links).toHaveLength(N);
  });
});
