import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AppConfigSchema } from "./app.js";

describe("AppConfigSchema (the offline switches)", () => {
  it("defaults to link checking off and memory-only storage", () => {
    const c = AppConfigSchema.parse({});
    expect(c.linkCheck).toEqual({ mode: "off", acknowledgeEgress: false });
    expect(c.storage).toEqual({ mode: "memory", ttlSeconds: 3600 });
  });

  it("accepts the shipped config/app.json, which must keep link checking off", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../../config/app.json", import.meta.url), "utf8"),
    );
    const c = AppConfigSchema.parse(raw);
    expect(c.linkCheck.mode).toBe("off");
    expect(c.linkCheck.acknowledgeEgress).toBe(false);
    expect(c.storage.mode).toBe("memory");
  });

  it("accepts the recorded mode without any acknowledgement (it makes no request)", () => {
    expect(
      AppConfigSchema.safeParse({ linkCheck: { mode: "recorded", recordedFile: "links.json" } })
        .success,
    ).toBe(true); // a recorded run now names its results file (M4), see below
  });

  it("refuses live link checking unless the operator explicitly acknowledges the egress", () => {
    expect(AppConfigSchema.safeParse({ linkCheck: { mode: "live" } }).success).toBe(false);
    expect(
      AppConfigSchema.safeParse({ linkCheck: { mode: "live", acknowledgeEgress: false } }).success,
    ).toBe(false);
    expect(
      AppConfigSchema.safeParse({ linkCheck: { mode: "live", acknowledgeEgress: true } }).success,
    ).toBe(true);
  });

  it("rejects unknown modes", () => {
    expect(AppConfigSchema.safeParse({ linkCheck: { mode: "cloud" } }).success).toBe(false);
    expect(AppConfigSchema.safeParse({ storage: { mode: "redis" } }).success).toBe(false);
  });

  it("needs a data directory for the file store, and none for memory", () => {
    expect(AppConfigSchema.safeParse({ storage: { mode: "file" } }).success).toBe(false);
    expect(
      AppConfigSchema.safeParse({ storage: { mode: "file", dataDir: "./data" } }).success,
    ).toBe(true);
    expect(AppConfigSchema.safeParse({ storage: { mode: "memory" } }).success).toBe(true);
  });

  it("keeps the time-to-live short (positive, at most one day)", () => {
    for (const ttlSeconds of [0, -1, 86401, 1.5]) {
      expect(
        AppConfigSchema.safeParse({ storage: { mode: "memory", ttlSeconds } }).success,
        String(ttlSeconds),
      ).toBe(false);
    }
    expect(
      AppConfigSchema.safeParse({ storage: { mode: "memory", ttlSeconds: 86400 } }).success,
    ).toBe(true);
  });

  it("serves on loopback port 3000 with the example brand by default", () => {
    const c = AppConfigSchema.parse({});
    expect(c.server).toEqual({ host: "127.0.0.1", port: 3000 });
    expect(c.brand).toBe("example-brand");
  });

  it("accepts a valid port and rejects out-of-range or fractional ports", () => {
    expect(AppConfigSchema.safeParse({ server: { port: 8080 } }).success).toBe(true);
    expect(AppConfigSchema.safeParse({ server: { port: 0 } }).success).toBe(true); // 0 = any free port (tests)
    for (const port of [-1, 65536, 80.5])
      expect(AppConfigSchema.safeParse({ server: { port } }).success, String(port)).toBe(false);
  });

  it("recorded link checking needs a recordedFile", () => {
    expect(AppConfigSchema.safeParse({ linkCheck: { mode: "recorded" } }).success).toBe(false);
    expect(
      AppConfigSchema.safeParse({
        linkCheck: { mode: "recorded", recordedFile: "fixtures/emails/broken-sample.links.json" },
      }).success,
    ).toBe(true);
  });

  it("brand names are plain file names (no path separators)", () => {
    for (const brand of ["../x", "a/b", "a\\b", ""])
      expect(AppConfigSchema.safeParse({ brand }).success, brand).toBe(false);
  });
});

describe("the opt-in live link demo settings", () => {
  it("are valid, live only with the acknowledgement, and the shipped settings stay off", () => {
    const read = (name: string): unknown =>
      JSON.parse(
        readFileSync(fileURLToPath(new URL(`../../../../config/${name}`, import.meta.url)), "utf8"),
      );
    const live = AppConfigSchema.parse(read("demo.live.app.json"));
    expect(live.linkCheck).toEqual({ mode: "live", acknowledgeEgress: true });
    expect(live.server.host).toBe("127.0.0.1");
    expect(AppConfigSchema.parse(read("app.json")).linkCheck.mode).toBe("off");
  });
});
