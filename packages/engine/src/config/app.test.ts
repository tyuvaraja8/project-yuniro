import { readFileSync } from "node:fs";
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
    expect(AppConfigSchema.safeParse({ linkCheck: { mode: "recorded" } }).success).toBe(true);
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
});
