import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ModelsConfigSchema } from "./config.js";

const parse = (c: unknown) => ModelsConfigSchema.safeParse(c);
const local = (baseUrl: string) => ({
  activeProvider: "local",
  allowedProviders: ["stub", "local"],
  local: { baseUrl },
  models: [{ id: "m", runsLocally: true }],
});

describe("ModelsConfigSchema: no online LLM, ever", () => {
  it("accepts the shipped config/models.json (stub only)", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../../config/models.json", import.meta.url), "utf8"),
    );
    const c = ModelsConfigSchema.parse(raw);
    expect(c.activeProvider).toBe("stub");
    expect(c.allowedProviders).toEqual(["stub"]);
  });

  it("defaults to the stub provider", () => {
    expect(ModelsConfigSchema.parse({}).activeProvider).toBe("stub");
  });

  it("rejects every online provider by name", () => {
    for (const p of ["openrouter", "anthropic", "openai", "huggingface", "azure"]) {
      expect(parse({ activeProvider: p, allowedProviders: [p] }).success, p).toBe(false);
    }
  });

  it("requires the active provider to be on the allowed list", () => {
    expect(parse({ activeProvider: "local", allowedProviders: ["stub"] }).success).toBe(false);
  });

  it("accepts a local provider only at a loopback or private network address", () => {
    for (const url of [
      "http://127.0.0.1:8080",
      "http://localhost:11434/v1",
      "http://10.0.0.5:8000",
      "http://192.168.1.20/v1",
      "https://models.internal/v1",
      "http://[::1]:9000",
    ]) {
      expect(parse(local(url)).success, url).toBe(true);
    }
  });

  it("refuses a local provider pointed at a public host, including look-alike tricks", () => {
    for (const url of [
      "https://openrouter.ai/api/v1",
      "https://api.anthropic.com",
      "http://8.8.8.8:8000",
      "http://127.0.0.1@evil.example/",
      "https://localhost.evil.example/",
      "not a url",
      "ftp://127.0.0.1/",
    ]) {
      expect(parse(local(url)).success, url).toBe(false);
    }
  });

  it("requires a base URL for the local provider", () => {
    expect(
      parse({ activeProvider: "local", allowedProviders: ["stub", "local"], models: [] }).success,
    ).toBe(false);
  });

  it("refuses a model entry that is not marked as running locally", () => {
    const bad = { ...local("http://127.0.0.1:8080"), models: [{ id: "m", runsLocally: false }] };
    expect(parse(bad).success).toBe(false);
  });
});
