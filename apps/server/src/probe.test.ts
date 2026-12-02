import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runProbe } from "./probe.js";

const KEY = "sk-test-NEVER-REAL-9876543210";
let server: Server | undefined;
let dir: string | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

async function setup(models: string[], provider = "hosted-demo") {
  server = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const model = (JSON.parse(data) as { model: string }).model;
      if (model.includes("down")) {
        res.writeHead(503);
        return res.end("{}");
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ finish_reason: "stop", message: { content: "OK" } }],
          usage: { completion_tokens: 3 },
        }),
      );
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  dir = await mkdtemp(join(tmpdir(), "yuniro-probe-"));
  await writeFile(
    join(dir, "models.json"),
    JSON.stringify({
      activeProvider: provider,
      allowedProviders: ["stub", "hosted-demo"],
      hostedDemo: { baseUrl, models, acknowledgeEgress: true },
    }),
  );
  return join(dir, "models.json");
}

describe("the model probe command", () => {
  it("prints one line per model with its time and outcome, and a summary", async () => {
    const file = await setup(["a/up:free", "a/down:free"]);
    const lines: string[] = [];
    const code = await runProbe({
      modelsFile: file,
      env: { OPENROUTER_API_KEY: KEY },
      write: (l) => lines.push(l),
    });
    const text = lines.join("\n");
    expect(text).toMatch(/a\/up:free\s+OK\s+\d+ ms/);
    expect(text).toMatch(/a\/down:free\s+FAILED.*status 503/);
    expect(text).toMatch(/1 of 2 models answered/);
    expect(code).toBe(0); // at least one answered
    expect(text).not.toContain(KEY);
  });

  it("exits non-zero when none answers", async () => {
    const file = await setup(["a/down:free"]);
    const code = await runProbe({
      modelsFile: file,
      env: { OPENROUTER_API_KEY: KEY },
      write: () => undefined,
    });
    expect(code).toBe(1);
  });

  it("explains a missing key without printing anything secret", async () => {
    const file = await setup(["a/up:free"]);
    const lines: string[] = [];
    const code = await runProbe({ modelsFile: file, env: {}, write: (l) => lines.push(l) });
    expect(code).toBe(1);
    expect(lines.join(" ")).toMatch(/OPENROUTER_API_KEY/);
  });

  it("refuses a models file that is not the hosted demo", async () => {
    const file = await setup(["a/up:free"], "stub");
    const lines: string[] = [];
    const code = await runProbe({
      modelsFile: file,
      env: { OPENROUTER_API_KEY: KEY },
      write: (l) => lines.push(l),
    });
    expect(code).toBe(1);
    expect(lines.join(" ")).toMatch(/hosted-demo|demo/i);
  });
});
