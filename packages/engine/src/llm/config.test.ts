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

describe("ModelsConfigSchema: the hosted demo provider (ADR-006 amended)", () => {
  const demo = (over: Record<string, unknown> = {}, hosted: Record<string, unknown> = {}) => ({
    activeProvider: "hosted-demo",
    allowedProviders: ["stub", "hosted-demo"],
    hostedDemo: { model: "example/free-model:free", acknowledgeEgress: true, ...hosted },
    ...over,
  });

  it("accepts the demo config with the acknowledgement and the default OpenRouter address", () => {
    const r = parse(demo());
    expect(r.success).toBe(true);
    if (r.success) {
      expect(r.data.hostedDemo?.baseUrl).toBe("https://openrouter.ai/api/v1");
      expect(r.data.hostedDemo?.timeoutMs).toBe(30000);
    }
  });

  it("is never the default and never allowed unless listed", () => {
    expect(ModelsConfigSchema.parse({}).activeProvider).toBe("stub");
    expect(parse(demo({ allowedProviders: ["stub"] })).success).toBe(false);
  });

  it("needs its settings block, a model, and the egress acknowledgement set to true", () => {
    expect(
      parse({ activeProvider: "hosted-demo", allowedProviders: ["hosted-demo"] }).success,
    ).toBe(false);
    expect(parse(demo({}, { model: "" })).success).toBe(false);
    expect(parse(demo({}, { acknowledgeEgress: false })).success).toBe(false);
    expect(parse(demo({}, { acknowledgeEgress: undefined })).success).toBe(false);
  });

  it("allows only the OpenRouter host over https, or a private address (for a local fake server)", () => {
    expect(parse(demo({}, { baseUrl: "https://openrouter.ai/api/v1" })).success).toBe(true);
    expect(parse(demo({}, { baseUrl: "http://127.0.0.1:9999/v1" })).success).toBe(true);
    for (const url of [
      "http://openrouter.ai/api/v1", // not https
      "https://api.openai.com/v1",
      "https://openrouter.ai.evil.example/v1",
      "https://user:pw@openrouter.ai/api/v1",
      "https://api.anthropic.com",
    ]) {
      expect(parse(demo({}, { baseUrl: url })).success, url).toBe(false);
    }
  });

  it("never lets the shipped config switch it on", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../../config/models.json", import.meta.url), "utf8"),
    );
    expect(ModelsConfigSchema.parse(raw).activeProvider).toBe("stub");
    expect(ModelsConfigSchema.parse(raw).allowedProviders).not.toContain("hosted-demo");
  });
});

describe("ModelsConfigSchema: hosted demo address, review fixes", () => {
  const demo = (baseUrl: string) => ({
    activeProvider: "hosted-demo",
    allowedProviders: ["hosted-demo"],
    hostedDemo: { model: "x/m", acknowledgeEgress: true, baseUrl },
  });

  it("outside OpenRouter only literal loopback is allowed: the key never goes to a name that could resolve publicly", () => {
    for (const url of [
      "http://collector.internal/v1",
      "http://printer.local/v1",
      "http://169.254.169.254/v1",
      "http://0.0.0.0/v1",
      "http://100.64.0.1/v1",
      "http://10.0.0.5/v1",
      "http://192.168.1.5/v1",
    ]) {
      expect(parse(demo(url)).success, url).toBe(false);
    }
    for (const url of [
      "http://localhost:9/v1",
      "http://127.0.0.1:9/v1",
      "http://127.0.0.2:9/v1",
      "http://[::1]:9/v1",
    ]) {
      expect(parse(demo(url)).success, url).toBe(true);
    }
  });

  it("allows no port on the OpenRouter host", () => {
    expect(parse(demo("https://openrouter.ai:8443/api/v1")).success).toBe(false);
    expect(parse(demo("https://openrouter.ai:443/api/v1")).success).toBe(false);
    expect(parse(demo("https://openrouter.ai/api/v1")).success).toBe(true);
  });
});

describe("ModelsConfigSchema: the hosted demo's ordered model list", () => {
  const cfg = (hosted: Record<string, unknown>) => ({
    activeProvider: "hosted-demo",
    allowedProviders: ["hosted-demo"],
    hostedDemo: { acknowledgeEgress: true, ...hosted },
  });
  const models = (hosted: Record<string, unknown>) => {
    const r = parse(cfg(hosted));
    return r.success ? r.data.hostedDemo : undefined;
  };

  it("keeps the models in the order written, with a 10 s budget for each", () => {
    const h = models({ models: ["nvidia/a:free", "nvidia/b:free", "nvidia/c:free"] });
    expect(h?.models).toEqual(["nvidia/a:free", "nvidia/b:free", "nvidia/c:free"]);
    expect(h?.modelTimeoutMs).toBe(10000);
  });

  it("still accepts a single `model`, as a list of one", () => {
    expect(models({ model: "nvidia/a:free" })?.models).toEqual(["nvidia/a:free"]);
  });

  it("drops a model named twice, keeping the first place", () => {
    expect(models({ models: ["x/a:free", "x/b:free", "x/a:free"] })?.models).toEqual([
      "x/a:free",
      "x/b:free",
    ]);
  });

  it("needs at least one model, and not both `model` and `models`", () => {
    expect(parse(cfg({})).success).toBe(false);
    expect(parse(cfg({ models: [] })).success).toBe(false);
    expect(parse(cfg({ model: "x/a:free", models: ["x/b:free"] })).success).toBe(false);
  });

  it("rejects a model name that is not a plain provider/model id, and more than six", () => {
    for (const bad of [
      "",
      "no-slash",
      "has space/x",
      "x/y\nz",
      "x/y?z=1",
      "../etc/passwd",
      "http://x/y",
    ]) {
      expect(parse(cfg({ models: [bad] })).success, bad).toBe(false);
    }
    const seven = Array.from({ length: 7 }, (_, i) => `x/m${i}:free`);
    expect(parse(cfg({ models: seven })).success).toBe(false);
  });

  it("bounds the per-model budget", () => {
    expect(models({ models: ["x/a:free"], modelTimeoutMs: 15000 })?.modelTimeoutMs).toBe(15000);
    expect(parse(cfg({ models: ["x/a:free"], modelTimeoutMs: 100 })).success).toBe(false);
    expect(parse(cfg({ models: ["x/a:free"], modelTimeoutMs: 999999 })).success).toBe(false);
  });

  it("the shipped demo config lists the demo models in the owner's order, ending with the free router", () => {
    const raw = JSON.parse(
      readFileSync(new URL("../../../../config/models.demo.json", import.meta.url), "utf8"),
    );
    expect(ModelsConfigSchema.parse(raw).hostedDemo?.models).toEqual([
      "nvidia/nemotron-3-ultra-550b-a55b:free",
      "nvidia/nemotron-3.5-super-vl:free",
      "nvidia/nemotron-3.5-lightning:free",
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free",
      "openrouter/free",
    ]);
  });
});
