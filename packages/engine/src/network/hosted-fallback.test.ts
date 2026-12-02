import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoGate } from "../llm/demo.js";
import { createHostedDemoProvider, type HostedAttempt } from "./hosted.js";

/**
 * The demo tries its models in the order written, and moves to the next when one fails, is
 * throttled, is slow (past its own budget) or answers with something unusable. A local fake of the
 * chat endpoint answers by model name; no real service is contacted.
 */

const KEY = "sk-test-NEVER-REAL-0123456789";
const sample = {
  html: "<p>Buy now, only today!</p>%%[ SET @a = 1 ]%%",
  subject: "S",
  preheader: "P",
};
const quote = "Buy now, only today!";

type Reply = { status: number; body?: string; headers?: Record<string, string>; hang?: boolean };

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

const good = JSON.stringify({
  choices: [
    {
      message: {
        content: JSON.stringify([{ quote, message: "Pressure wording.", confidence: "medium" }]),
      },
    },
  ],
});
const garbage = JSON.stringify({
  choices: [{ message: { content: "Sorry, I can not do that." } }],
});

async function start(byModel: Record<string, Reply>) {
  const asked: string[] = [];
  server = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      const model = (JSON.parse(data) as { model: string }).model;
      asked.push(model);
      const r = byModel[model] ?? { status: 500 };
      if (r.hang) return; // never answers: the caller's budget must cut it off
      res.writeHead(r.status, { "content-type": "application/json", ...(r.headers ?? {}) });
      res.end(r.body ?? "{}");
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, asked };
}

function make(
  baseUrl: string,
  models: string[],
  attempts: HostedAttempt[] = [],
  modelTimeoutMs = 400,
) {
  return createHostedDemoProvider({
    config: { baseUrl, models, timeoutMs: 5000, modelTimeoutMs },
    apiKey: KEY,
    gate: createDemoGate([sample]),
    onAttempt: (a) => attempts.push(a),
  });
}
const signal = () => new AbortController().signal;

describe("the ordered model list", () => {
  it("uses the first model when it works, and never touches the others", async () => {
    const { baseUrl, asked } = await start({ "a/one:free": { status: 200, body: good } });
    const out = (await make(baseUrl, ["a/one:free", "a/two:free"]).review(sample, {
      signal: signal(),
    })) as unknown[];
    expect(out).toHaveLength(1);
    expect(asked).toEqual(["a/one:free"]);
  });

  it("moves on when a model is throttled (429), without waiting out its Retry-After", async () => {
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 429, headers: { "retry-after": "30" } },
      "a/two:free": { status: 200, body: good },
    });
    const started = Date.now();
    const out = (await make(baseUrl, ["a/one:free", "a/two:free"]).review(sample, {
      signal: signal(),
    })) as unknown[];
    expect(out).toHaveLength(1);
    expect(asked).toEqual(["a/one:free", "a/two:free"]); // one try on the first, no retry
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("moves on when a model fails outright, is down, or sends an error status", async () => {
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 503 },
      "a/two:free": { status: 404 },
      "a/three:free": { status: 200, body: good },
    });
    const out = (await make(baseUrl, ["a/one:free", "a/two:free", "a/three:free"]).review(sample, {
      signal: signal(),
    })) as unknown[];
    expect(out).toHaveLength(1);
    expect(asked).toEqual(["a/one:free", "a/two:free", "a/three:free"]);
  });

  it("moves on when a model is too slow: its own budget ends and the next one is asked", async () => {
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 200, hang: true },
      "a/two:free": { status: 200, body: good },
    });
    const started = Date.now();
    const out = (await make(baseUrl, ["a/one:free", "a/two:free"], [], 300).review(sample, {
      signal: signal(),
    })) as unknown[];
    expect(out).toHaveLength(1);
    expect(asked).toEqual(["a/one:free", "a/two:free"]);
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(250);
    expect(took).toBeLessThan(3000);
  });

  it("moves on when a model answers with something that is not a usable list", async () => {
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 200, body: garbage },
      "a/two:free": { status: 200, body: "not json at all" },
      "a/three:free": { status: 200, body: good },
    });
    const out = (await make(baseUrl, ["a/one:free", "a/two:free", "a/three:free"]).review(sample, {
      signal: signal(),
    })) as unknown[];
    expect(out).toHaveLength(1);
    expect(asked).toHaveLength(3);
  });

  it("the explainer walks the same list", async () => {
    const code = "%%[ SET @a = 1 ]%%";
    const reply = JSON.stringify({
      choices: [
        { message: { content: JSON.stringify([{ quote: code, text: "Sets a number." }]) } },
      ],
    });
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 429 },
      "a/two:free": { status: 200, body: reply },
    });
    const out = (await make(baseUrl, ["a/one:free", "a/two:free"]).explain!(sample, {
      signal: signal(),
    })) as Array<{ text: string }>;
    expect(out[0]?.text).toBe("Sets a number.");
    expect(asked).toEqual(["a/one:free", "a/two:free"]);
  });

  it("when every model fails, it fails once with the last status and nothing else", async () => {
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 503 },
      "a/two:free": { status: 502 },
      "a/three:free": { status: 401, body: JSON.stringify({ error: KEY }) },
    });
    const err = await make(baseUrl, ["a/one:free", "a/two:free", "a/three:free"])
      .review(sample, { signal: signal() })
      .then(
        () => undefined,
        (e: unknown) => e as Error & { status?: number },
      );
    expect(err?.status).toBe(401);
    expect(`${err?.message}${err?.stack}`).not.toContain(KEY);
    expect(asked).toEqual(["a/one:free", "a/two:free", "a/three:free"]);
  });

  it("only the LAST model gets the one polite retry after a 429", async () => {
    let n = 0;
    server = createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        n += 1;
        res.writeHead(n <= 2 ? 429 : 200, {
          "retry-after": "0",
          "content-type": "application/json",
        });
        res.end(n <= 2 ? "{}" : good);
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const out = (await make(baseUrl, ["a/one:free", "a/two:free"]).review(sample, {
      signal: signal(),
    })) as unknown[];
    expect(out).toHaveLength(1);
    expect(n).toBe(3); // first model once, last model twice
  });

  it("stops at once when the caller gives up, and tries no further model", async () => {
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 200, hang: true },
      "a/two:free": { status: 200, body: good },
    });
    const c = new AbortController();
    const pending = make(baseUrl, ["a/one:free", "a/two:free"], [], 5000).review(sample, {
      signal: c.signal,
    });
    setTimeout(() => c.abort(), 80);
    await expect(pending).rejects.toThrow();
    await new Promise((r) => setTimeout(r, 100));
    expect(asked).toEqual(["a/one:free"]);
  });

  it("refuses other content before any model is asked", async () => {
    const { baseUrl, asked } = await start({ "a/one:free": { status: 200, body: good } });
    await expect(
      make(baseUrl, ["a/one:free"]).review({ html: "<p>real email</p>" }, { signal: signal() }),
    ).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  it("reports each attempt (model, outcome, status) and never any content", async () => {
    const attempts: HostedAttempt[] = [];
    const { baseUrl } = await start({
      "a/one:free": { status: 429 },
      "a/two:free": { status: 200, body: good },
    });
    await make(baseUrl, ["a/one:free", "a/two:free"], attempts).review(sample, {
      signal: signal(),
    });
    expect(attempts).toEqual([
      { model: "a/one:free", ok: false, status: 429 },
      { model: "a/two:free", ok: true },
    ]);
    expect(JSON.stringify(attempts)).not.toContain("Buy now");
  });
});
