import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createDemoGate, NotDemoSampleError } from "../llm/demo.js";
import { createHostedDemoProvider } from "./hosted.js";

/** A local fake of an OpenAI-compatible chat endpoint. No real service is ever contacted. */

const KEY = "sk-test-NEVER-REAL-0123456789";
const code = "%%[ SET @n = AttributeValue('FirstName') ]%%";
const sample = {
  html: `<p>Hello</p><p>Buy now, only today!</p>${code}`,
  subject: "Spring offer",
  preheader: "Hi",
};

interface Seen {
  count: number;
  auth?: string | undefined;
  path?: string | undefined;
  body?: { model: string; messages: Array<{ role: string; content: string }> } | undefined;
}

let server: Server | undefined;
afterEach(async () => {
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function start(
  reply: (req: IncomingMessage) => {
    status: number;
    body: string;
    headers?: Record<string, string>;
  },
): Promise<{ baseUrl: string; seen: Seen }> {
  const seen: Seen = { count: 0 };
  server = createServer((req, res) => {
    seen.count += 1;
    seen.auth = req.headers.authorization;
    seen.path = req.url;
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      try {
        seen.body = JSON.parse(data);
      } catch {
        seen.body = undefined;
      }
      const r = reply(req);
      res.writeHead(r.status, { "content-type": "application/json", ...(r.headers ?? {}) });
      res.end(r.body);
    });
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as AddressInfo;
  return { baseUrl: `http://127.0.0.1:${port}/v1`, seen };
}

const completion = (content: string) =>
  JSON.stringify({ choices: [{ message: { role: "assistant", content } }] });

function provider(
  baseUrl: string,
  over: Partial<Parameters<typeof createHostedDemoProvider>[0]> = {},
) {
  return createHostedDemoProvider({
    config: { baseUrl, models: ["example/free:free"], timeoutMs: 5000, modelTimeoutMs: 5000 },
    apiKey: KEY,
    gate: createDemoGate([sample]),
    ...over,
  });
}
const signal = () => new AbortController().signal;

describe("the hosted demo client", () => {
  it("refuses content that is not a shipped sample BEFORE any request is made", async () => {
    const { baseUrl, seen } = await start(() => ({ status: 200, body: completion("[]") }));
    const p = provider(baseUrl);
    await expect(
      p.review({ html: "<p>real subscriber email</p>" }, { signal: signal() }),
    ).rejects.toBeInstanceOf(NotDemoSampleError);
    await expect(
      p.explain!({ ...sample, subject: "edited" }, { signal: signal() }),
    ).rejects.toBeInstanceOf(NotDemoSampleError);
    expect(seen.count).toBe(0);
  });

  it("sends a sample to /chat/completions with the key in the header only, and never in the body", async () => {
    const { baseUrl, seen } = await start(() => ({ status: 200, body: completion("[]") }));
    await provider(baseUrl).review(sample, { signal: signal() });
    expect(seen.count).toBe(1);
    expect(seen.path).toBe("/v1/chat/completions");
    expect(seen.auth).toBe(`Bearer ${KEY}`);
    expect(seen.body?.model).toBe("example/free:free");
    const sent = JSON.stringify(seen.body);
    expect(sent).not.toContain(KEY);
    expect(sent).toContain("Buy now, only today!");
  });

  it("turns the model's quotes into exact spans, and drops quotes that are not in the HTML", async () => {
    const quote = "Buy now, only today!";
    const reply = completion(
      "```json\n" +
        JSON.stringify([
          { quote, message: "Pressure wording.", confidence: "medium" },
          { quote: "this text is not in the email", message: "Invented.", confidence: "high" },
        ]) +
        "\n```",
    );
    const { baseUrl } = await start(() => ({ status: 200, body: reply }));
    const raw = (await provider(baseUrl).review(sample, { signal: signal() })) as Array<{
      span: { start: number; end: number };
      message: string;
      confidence: string;
    }>;
    expect(raw).toHaveLength(1);
    const start0 = sample.html.indexOf(quote);
    expect(raw[0]).toMatchObject({
      message: "Pressure wording.",
      confidence: "medium",
      span: { start: start0, end: start0 + quote.length },
    });
  });

  it("explains AMPscript with located spans", async () => {
    const reply = completion(JSON.stringify([{ quote: code, text: "Looks up the first name." }]));
    const { baseUrl, seen } = await start(() => ({ status: 200, body: reply }));
    const raw = (await provider(baseUrl).explain!(sample, { signal: signal() })) as Array<{
      span: { start: number; end: number };
      text: string;
    }>;
    const at = sample.html.indexOf(code);
    expect(raw).toEqual([
      { span: { start: at, end: at + code.length }, text: "Looks up the first name." },
    ]);
    expect(seen.body?.messages.map((m) => m.content).join("\n")).toMatch(/AMPscript/);
  });

  it("a reply that is not a JSON array is an error, not findings", async () => {
    const { baseUrl } = await start(() => ({
      status: 200,
      body: completion("Sorry, I cannot help."),
    }));
    await expect(provider(baseUrl).review(sample, { signal: signal() })).rejects.toThrow();
  });

  it("an error status fails with a generic message: no key, no reply body, no email text", async () => {
    const { baseUrl } = await start(() => ({
      status: 401,
      body: JSON.stringify({ error: `bad key ${KEY} for <p>Hello</p>` }),
    }));
    const err = await provider(baseUrl)
      .review(sample, { signal: signal() })
      .then(
        () => undefined,
        (e: unknown) => e as Error,
      );
    expect(err).toBeInstanceOf(Error);
    const text = `${err!.message} ${err!.stack ?? ""}`;
    expect(text).not.toContain(KEY);
    expect(text).not.toContain("Hello");
    expect(text).toContain("401");
  });

  it("puts the status number on the error so the caller can log it", async () => {
    const { baseUrl } = await start(() => ({ status: 429, body: "{}" }));
    const err = await provider(baseUrl)
      .review(sample, { signal: signal() })
      .then(
        () => undefined,
        (e: unknown) => e as Error & { status?: number },
      );
    expect(err?.status).toBe(429);
  });

  it("retries once after a 429 and uses the second answer", async () => {
    let n = 0;
    const { baseUrl, seen } = await start(() => {
      n += 1;
      return n === 1
        ? { status: 429, body: "{}", headers: { "retry-after": "0" } }
        : { status: 200, body: completion("[]") };
    });
    await expect(provider(baseUrl).review(sample, { signal: signal() })).resolves.toEqual([]);
    expect(seen.count).toBe(2);
  });

  it("gives up after one retry: a second 429 is an error carrying the status", async () => {
    const { baseUrl, seen } = await start(() => ({
      status: 429,
      body: "{}",
      headers: { "retry-after": "0" },
    }));
    const err = await provider(baseUrl)
      .review(sample, { signal: signal() })
      .then(
        () => undefined,
        (e: unknown) => e as Error & { status?: number },
      );
    expect(err?.status).toBe(429);
    expect(seen.count).toBe(2); // never more than one retry
  });

  it("does not retry other errors", async () => {
    const { baseUrl, seen } = await start(() => ({ status: 401, body: "{}" }));
    await expect(provider(baseUrl).review(sample, { signal: signal() })).rejects.toThrow();
    expect(seen.count).toBe(1);
  });

  it("stops waiting for a retry when the caller aborts", async () => {
    const { baseUrl } = await start(() => ({
      status: 429,
      body: "{}",
      headers: { "retry-after": "5" },
    }));
    const c = new AbortController();
    const started = Date.now();
    const pending = provider(baseUrl).review(sample, { signal: c.signal });
    setTimeout(() => c.abort(), 50);
    await expect(pending).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("does not follow a redirect to another host", async () => {
    const { baseUrl, seen } = await start(() => ({
      status: 302,
      body: "",
      headers: { location: "http://127.0.0.1:1/elsewhere" },
    }));
    await expect(provider(baseUrl).review(sample, { signal: signal() })).rejects.toThrow();
    expect(seen.count).toBe(1);
  });

  it("stops when the caller aborts", async () => {
    const { baseUrl } = await start(() => ({ status: 200, body: completion("[]") }));
    const c = new AbortController();
    c.abort();
    await expect(provider(baseUrl).review(sample, { signal: c.signal })).rejects.toThrow();
  });

  it("refuses a missing, blank or odd key when it is built", () => {
    for (const apiKey of ["", "   ", "has space", "line\nbreak"]) {
      expect(() => provider("http://127.0.0.1:9/v1", { apiKey }), JSON.stringify(apiKey)).toThrow(
        /key/i,
      );
    }
  });

  it("refuses an empty gate, since nothing could ever be sent", () => {
    expect(() => provider("http://127.0.0.1:9/v1", { gate: createDemoGate([]) })).toThrow(
      /sample/i,
    );
  });

  it("names itself hosted-demo", () => {
    expect(provider("http://127.0.0.1:9/v1").name).toBe("hosted-demo");
  });
});
