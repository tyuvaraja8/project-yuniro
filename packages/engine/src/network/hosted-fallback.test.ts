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
      { model: "a/one:free", ok: false, status: 429, reason: "status" },
      { model: "a/two:free", ok: true },
    ]);
    expect(JSON.stringify(attempts)).not.toContain("Buy now");
  });
});

describe("why an attempt failed, and what the model sent back", () => {
  it("names the reason: status, timeout, bad reply, and no connection", async () => {
    const attempts: HostedAttempt[] = [];
    const { baseUrl } = await start({
      "a/one:free": { status: 503 },
      "a/two:free": { status: 200, hang: true },
      "a/three:free": { status: 200, body: garbage },
      "a/four:free": { status: 200, body: good },
    });
    await make(
      baseUrl,
      ["a/one:free", "a/two:free", "a/three:free", "a/four:free"],
      attempts,
      250,
    ).review(sample, { signal: signal() });
    expect(attempts.map((a) => [a.model, a.ok, a.reason])).toEqual([
      ["a/one:free", false, "status"],
      ["a/two:free", false, "timeout"],
      ["a/three:free", false, "bad-reply"],
      ["a/four:free", true, undefined],
    ]);
  });

  it("says 'no-connection' when nothing is listening", async () => {
    const attempts: HostedAttempt[] = [];
    const err = await make("http://127.0.0.1:9/v1", ["a/one:free"], attempts)
      .review(sample, { signal: signal() })
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toBeInstanceOf(Error);
    expect(attempts[0]).toMatchObject({ ok: false, reason: "no-connection" });
  });

  it("hands over a short preview of each reply only when asked, never the key", async () => {
    const replies: Array<{ model: string; chars: number; preview: string; finish?: string }> = [];
    const long = "x".repeat(1000);
    const body = JSON.stringify({
      choices: [
        {
          finish_reason: "stop",
          message: { content: JSON.stringify([{ quote, message: long, confidence: "low" }]) },
        },
      ],
    });
    const { baseUrl } = await start({ "a/one:free": { status: 200, body } });
    const p = createHostedDemoProvider({
      config: { baseUrl, models: ["a/one:free"], timeoutMs: 5000 },
      apiKey: KEY,
      gate: createDemoGate([sample]),
      onReply: (r) => replies.push(r),
    });
    await p.review(sample, { signal: signal() });
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ model: "a/one:free", finish: "stop" });
    expect(replies[0]!.preview.length).toBeLessThanOrEqual(400);
    expect(replies[0]!.chars).toBeGreaterThan(1000);
    expect(JSON.stringify(replies)).not.toContain(KEY);

    // and with no listener, nothing is recorded or built
    const quiet = make(baseUrl, ["a/one:free"]);
    await expect(quiet.review(sample, { signal: signal() })).resolves.toBeDefined();
  });

  it("notes a reply with no text (a model that only 'thought') instead of hiding it", async () => {
    const replies: Array<{ preview: string; finish?: string }> = [];
    const body = JSON.stringify({
      choices: [{ finish_reason: "length", message: { content: null, reasoning: "thinking..." } }],
    });
    const { baseUrl } = await start({ "a/one:free": { status: 200, body } });
    const p = createHostedDemoProvider({
      config: { baseUrl, models: ["a/one:free"], timeoutMs: 5000 },
      apiKey: KEY,
      gate: createDemoGate([sample]),
      onReply: (r) => replies.push(r),
    });
    await expect(p.review(sample, { signal: signal() })).rejects.toThrow();
    expect(replies[0]).toMatchObject({ finish: "length" });
    expect(replies[0]!.preview).toMatch(/no text/i);
  });
});

describe("the request asks reasoning models to keep their thinking short", () => {
  it("sends a low reasoning effort with the thinking hidden, and a cap on the answer", async () => {
    const bodies: Array<Record<string, unknown>> = [];
    server = createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        bodies.push(JSON.parse(data));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(good);
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    await make(baseUrl, ["a/one:free"]).review(sample, { signal: signal() });
    expect(bodies[0]).toMatchObject({
      model: "a/one:free",
      temperature: 0,
      max_tokens: 2048,
      reasoning: { effort: "low", exclude: true },
    });
  });
});

describe("the rundown goes through the same models and the same gate", () => {
  const items = [
    {
      rule: "LINK-005",
      severity: "blocker",
      message: "Staging link.",
      text: "https://staging.example.com",
    },
  ];
  const verdict = { result: "no-go" as const, blockers: 1, warnings: 0 };
  const reply = JSON.stringify({
    choices: [{ message: { content: JSON.stringify(["Fix the staging link first."]) } }],
  });

  it("sends the findings only, not the email, and returns the model's one string", async () => {
    const bodies: string[] = [];
    server = createServer((req, res) => {
      let data = "";
      req.on("data", (c) => (data += c));
      req.on("end", () => {
        bodies.push(data);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(reply);
      });
    });
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    const out = await make(baseUrl, ["a/one:free"]).rundown!(
      { ...sample, items, verdict },
      { signal: signal() },
    );
    expect(out).toEqual(["Fix the staging link first."]);
    expect(bodies[0]).toContain("Staging link.");
    expect(bodies[0]).not.toContain("Buy now"); // the email text is not in the request
    expect(bodies[0]).not.toContain("%%[");
    expect(bodies[0]!.length).toBeLessThan(3000);
  });

  it("refuses a request whose content is not a shipped sample, before any model is asked", async () => {
    const { baseUrl, asked } = await start({ "a/one:free": { status: 200, body: reply } });
    await expect(
      make(baseUrl, ["a/one:free"]).rundown!(
        { html: "<p>real</p>", items, verdict },
        { signal: signal() },
      ),
    ).rejects.toThrow();
    expect(asked).toEqual([]);
  });

  it("falls back to the next model when the first is throttled", async () => {
    const { baseUrl, asked } = await start({
      "a/one:free": { status: 429 },
      "a/two:free": { status: 200, body: reply },
    });
    const out = await make(baseUrl, ["a/one:free", "a/two:free"]).rundown!(
      { ...sample, items, verdict },
      { signal: signal() },
    );
    expect(out).toEqual(["Fix the staging link first."]);
    expect(asked).toEqual(["a/one:free", "a/two:free"]);
  });
});
