import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { startServer, type Running } from "./main.js";

/**
 * Demo mode, end to end, against a local fake model server (no real service is contacted).
 * ADR-006 amended: only the shipped synthetic samples may ever be sent.
 */

const repo = process.cwd();
const KEY = "sk-test-NEVER-REAL-9876543210";

const running: Running[] = [];
const temps: string[] = [];
let fake: Server | undefined;
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const t of temps.splice(0)) await rm(t, { recursive: true, force: true });
  await new Promise<void>((r) => (fake ? fake.close(() => r()) : r()));
  fake = undefined;
});

interface Seen {
  count: number;
  bodies: string[];
}

/** A fake chat endpoint that answers the review and the explainer from the request's own text. */
async function startFake(): Promise<{ baseUrl: string; seen: Seen }> {
  const seen: Seen = { count: 0, bodies: [] };
  fake = createServer((req, res) => {
    let data = "";
    req.on("data", (c) => (data += c));
    req.on("end", () => {
      seen.count += 1;
      seen.bodies.push(data);
      const body = JSON.parse(data) as { messages: Array<{ content: string }> };
      const prompt = body.messages.map((m) => m.content).join("\n");
      if (prompt.includes("Findings, most important first")) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: "assistant",
                  content: JSON.stringify(["Fix the alt text first, then the link wording."]),
                },
              },
            ],
          }),
        );
      }
      const explain = prompt.includes("explain AMPscript");
      const block = /%%\[[\s\S]*?\]%%/.exec(prompt)?.[0] ?? "";
      const reply = explain
        ? [{ quote: block, text: "Works out the member's discount rate from their tier." }]
        : [
            {
              quote: 'alt="image1.jpg"',
              message: "The hero image's alt text is a file name, not a description.",
              confidence: "high",
            },
            { quote: "text that is not in the email", message: "Invented.", confidence: "high" },
          ];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: JSON.stringify(reply) } }],
        }),
      );
    });
  });
  await new Promise<void>((r) => fake!.listen(0, "127.0.0.1", () => r()));
  return { baseUrl: `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`, seen };
}

async function demoRoot(baseUrl: string, extra: Record<string, unknown> = {}): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "yuniro-demo-"));
  temps.push(root);
  await cp(join(repo, "config"), join(root, "config"), { recursive: true });
  await writeFile(
    join(root, "config", "models.demo.json"),
    JSON.stringify({
      activeProvider: "hosted-demo",
      allowedProviders: ["stub", "hosted-demo"],
      hostedDemo: {
        baseUrl,
        model: "example/free:free",
        acknowledgeEgress: true,
        timeoutMs: 5000,
        tasks: ["review", "explain"],
        ...extra,
      },
    }),
  );
  return root;
}

const logs: Array<Record<string, unknown>> = [];
async function go(
  root: string,
  demo: boolean,
  env: Record<string, string | undefined> = { OPENROUTER_API_KEY: KEY },
) {
  const r = await startServer({
    root,
    overrides: { server: { port: 0 } },
    log: (e) => void logs.push(e),
    ...(demo
      ? {
          modelsConfig: "config/models.demo.json",
          demoSamplesDir: join(repo, "fixtures", "demo"),
          env,
        }
      : {}),
  });
  running.push(r);
  return r;
}

type Created = { html: string; subject?: string; preheader?: string };
async function analyse(base: string, input: Created) {
  const res = await fetch(base + "/api/analyses", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  expect(res.status).toBe(201);
  const { id } = (await res.json()) as { id: string };
  await (await fetch(`${base}/api/analyses/${id}/events`)).text(); // ends when the analysis completes
  return (await (await fetch(`${base}/api/analyses/${id}`)).json()) as {
    stages: Record<string, { state: string }>;
    findings: Array<{
      id: string;
      source: string;
      severity: string;
      status: string;
      message: string;
      span: { start: number; end: number };
    }>;
    explanations: Array<{ span: { start: number; end: number }; text: string }>;
    verdict: { openBlockers: string[] };
    currentHtml: string;
  };
}

describe("demo mode: shipped samples reach the model, nothing else does", () => {
  it("offers the shipped samples and sends one: AI findings and AMPscript explanations arrive", async () => {
    const { baseUrl, seen } = await startFake();
    const r = await go(await demoRoot(baseUrl), true);
    const base = `http://127.0.0.1:${r.port}`;
    const samples = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      id: string;
      html: string;
      subject?: string;
      preheader?: string;
    }>;
    expect(samples.map((s) => s.id)).toEqual(["order-update", "spring-sale"]);
    const spring = samples.find((s) => s.id === "spring-sale")!;

    const a = await analyse(base, {
      html: spring.html,
      subject: spring.subject!,
      preheader: spring.preheader!,
    });
    expect(a.stages.llm?.state).toBe("done");
    expect(seen.count).toBe(2); // one review, one explainer

    const ai = a.findings.filter((f) => f.source === "llm");
    expect(ai).toHaveLength(1); // the invented quote was dropped
    expect(ai[0]!.severity).toBe("warning"); // never above a warning
    expect(a.currentHtml.slice(ai[0]!.span.start, ai[0]!.span.end)).toBe('alt="image1.jpg"');

    expect(a.explanations).toHaveLength(1);
    const e = a.explanations[0]!;
    expect(a.currentHtml.slice(e.span.start, e.span.end).startsWith("%%[")).toBe(true);
    expect(e.text).toMatch(/discount/);

    // the model's words never decide the verdict
    expect(a.verdict.openBlockers).not.toContain(ai[0]!.id);
  });

  it("sends nothing for pasted or edited content: the stage is skipped and the model is never called", async () => {
    const { baseUrl, seen } = await startFake();
    const r = await go(await demoRoot(baseUrl), true);
    const base = `http://127.0.0.1:${r.port}`;
    const [spring] = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      html: string;
      subject?: string;
    }>;

    const edited = await analyse(base, { html: spring!.html + "\n<!-- edited -->" });
    expect(edited.stages.llm?.state).toBe("skipped");
    expect(edited.findings.filter((f) => f.source === "llm")).toEqual([]);
    expect(edited.explanations).toEqual([]);

    const real = await analyse(base, {
      html: '<html><body><p>Dear Jane Smith, your account 4111 1111 1111 1111</p><a href="%%unsub_center_url%%">Unsubscribe</a></body></html>',
      subject: "Your statement",
    });
    expect(real.stages.llm?.state).toBe("skipped");

    expect(seen.count).toBe(0);
    expect(logs.some((l) => l.event === "advisory" && l.reason === "not-demo-sample")).toBe(true);
  });

  it("changing the subject of a sample also stops it (the whole content must match)", async () => {
    const { baseUrl, seen } = await startFake();
    const r = await go(await demoRoot(baseUrl), true);
    const base = `http://127.0.0.1:${r.port}`;
    const [spring] = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      html: string;
    }>;
    const a = await analyse(base, { html: spring!.html, subject: "Something else entirely" });
    expect(a.stages.llm?.state).toBe("skipped");
    expect(seen.count).toBe(0);
  });

  it("never lets the key into a log line or a report", async () => {
    const { baseUrl } = await startFake();
    const r = await go(await demoRoot(baseUrl), true);
    const base = `http://127.0.0.1:${r.port}`;
    const [spring] = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      html: string;
      subject?: string;
      preheader?: string;
    }>;
    const a = await analyse(base, {
      html: spring!.html,
      subject: spring!.subject!,
      preheader: spring!.preheader!,
    });
    expect(JSON.stringify(a)).not.toContain(KEY);
    expect(JSON.stringify(logs)).not.toContain(KEY);
    const res = await fetch(
      `${base}/api/analyses/${(a as unknown as { id: string }).id}/export.html`,
    );
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(KEY);
  });

  it("warns loudly at start-up that demo mode is on", async () => {
    const { baseUrl } = await startFake();
    logs.length = 0;
    await go(await demoRoot(baseUrl), true);
    expect(
      logs.some((l) => l.event === "warning" && String(l.message).includes("Demo mode is ON")),
    ).toBe(true);
    expect(logs.find((l) => l.event === "started")?.llm).toBe("hosted-demo");
  });
});

describe("demo mode needs its own switch and its own key", () => {
  it("refuses to start without OPENROUTER_API_KEY, and says where the key comes from", async () => {
    const { baseUrl } = await startFake();
    const root = await demoRoot(baseUrl);
    for (const env of [{}, { OPENROUTER_API_KEY: "" }, { OPENROUTER_API_KEY: "   " }]) {
      await expect(go(root, true, env)).rejects.toThrow(/OPENROUTER_API_KEY/);
    }
  });

  it("refuses to start with no demo sample to send", async () => {
    const { baseUrl } = await startFake();
    const root = await demoRoot(baseUrl);
    const empty = await mkdtemp(join(tmpdir(), "yuniro-empty-"));
    temps.push(empty);
    await expect(
      startServer({
        root,
        overrides: { server: { port: 0 } },
        log: () => undefined,
        modelsConfig: "config/models.demo.json",
        demoSamplesDir: empty,
        env: { OPENROUTER_API_KEY: KEY },
      }),
    ).rejects.toThrow(/sample/i);
  });

  it("the shipped configuration offers the two sample emails but builds no model, and the AI stage is skipped", async () => {
    const { seen } = await startFake();
    const r = await go(repo, false);
    const base = `http://127.0.0.1:${r.port}`;
    const offered = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      id: string;
    }>;
    expect(offered.map((d) => d.id).sort()).toEqual(["order-update", "spring-sale"]);
    const a = await analyse(base, { html: "<html><body><p>Hi</p></body></html>" });
    expect(a.stages.llm?.state).toBe("skipped");
    expect(seen.count).toBe(0);
    expect(logs.find((l) => l.event === "started" && l.llm === "off")).toBeDefined();
  });

  it("a demo config can not be loaded in place of the shipped one by accident: the default file is still models.json", async () => {
    const { baseUrl } = await startFake();
    const root = await demoRoot(baseUrl);
    const r = await startServer({ root, overrides: { server: { port: 0 } }, log: () => undefined });
    running.push(r);
    const base = `http://127.0.0.1:${r.port}`;
    expect(await (await fetch(base + "/api/demo-samples")).json()).toEqual([]);
  });
});

describe("debug logging of model replies", () => {
  async function samplePick(base: string) {
    const [spring] = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      id: string;
      html: string;
      subject?: string;
      preheader?: string;
    }>;
    return spring!;
  }

  it("is off by default: no reply text is logged, only the attempts", async () => {
    const { baseUrl } = await startFake();
    logs.length = 0;
    const r = await go(await demoRoot(baseUrl), true);
    const base = `http://127.0.0.1:${r.port}`;
    const s = await samplePick(base);
    await analyse(base, { html: s.html, subject: s.subject!, preheader: s.preheader! });
    expect(logs.some((l) => l.event === "model_reply")).toBe(false);
    expect(logs.some((l) => l.event === "model_attempt" && l.ok === true)).toBe(true);
  });

  it("with logReplies on, logs a short preview of each reply (never the key or the whole email)", async () => {
    const { baseUrl } = await startFake();
    logs.length = 0;
    const r = await go(await demoRoot(baseUrl, { logReplies: true }), true);
    const base = `http://127.0.0.1:${r.port}`;
    const s = await samplePick(base);
    await analyse(base, { html: s.html, subject: s.subject!, preheader: s.preheader! });
    const replies = logs.filter((l) => l.event === "model_reply");
    expect(replies.length).toBe(2); // the review and the explainer
    for (const rep of replies) {
      expect(String(rep.preview).length).toBeLessThanOrEqual(400);
      expect(typeof rep.chars).toBe("number");
    }
    expect(JSON.stringify(logs)).not.toContain(KEY);
    expect(JSON.stringify(replies)).not.toContain("<!DOCTYPE"); // a reply preview is not the email
  });
});

describe("the tight AI task: a rundown of the findings only", () => {
  async function sample(base: string) {
    const [spring] = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      html: string;
      subject?: string;
      preheader?: string;
    }>;
    return spring!;
  }
  const run = async (extra: Record<string, unknown> = { tasks: ["rundown"] }) => {
    const { baseUrl, seen } = await startFake();
    const r = await go(await demoRoot(baseUrl, extra), true);
    const base = `http://127.0.0.1:${r.port}`;
    return { base, seen, s: await sample(base) };
  };
  const analyseFull = (base: string, s: { html: string; subject?: string; preheader?: string }) =>
    analyse(base, { html: s.html, subject: s.subject!, preheader: s.preheader! }) as Promise<
      Awaited<ReturnType<typeof analyse>> & {
        rundown?: { text: string; source: string };
        id: string;
      }
    >;

  it("makes ONE small request that carries the findings and none of the email", async () => {
    const { base, seen, s } = await run();
    const a = await analyseFull(base, s);
    expect(seen.count).toBe(1);
    const sent = seen.bodies[0]!;
    expect(sent).toContain("Findings, most important first");
    expect(sent).not.toContain("<!DOCTYPE");
    expect(sent).not.toContain("%%[");
    expect(sent).not.toContain("Brightleaf Goods, 100 Sample Street"); // no email body text
    expect(sent.length).toBeLessThan(5000);
    expect(a.rundown).toEqual({
      text: "Fix the alt text first, then the link wording.",
      source: "llm",
    });
    expect(a.stages.llm?.state).toBe("done");
  });

  it("the rundown never changes the verdict or adds findings", async () => {
    const { base, s } = await run();
    const withAi = await analyseFull(base, s);
    const { base: base2, s: s2 } = await run({ tasks: ["rundown"], logReplies: false });
    expect((await analyseFull(base2, s2)).verdict).toEqual(withAi.verdict);
    expect(withAi.findings.every((f) => f.source === "rule")).toBe(true);
  });

  it("is skipped, with no request, for pasted or edited content", async () => {
    const { base, seen, s } = await run();
    const a = await analyse(base, { html: s.html + " <!-- edited -->" });
    expect(a.stages.llm?.state).toBe("skipped");
    expect(seen.count).toBe(0);
  });

  it("goes stale and is cleared when a person changes anything: a fix, Mark as OK or a new subject", async () => {
    const { base, s } = await run();
    const a = await analyseFull(base, s);
    expect(a.rundown).toBeDefined();
    const blocker = a.verdict.openBlockers[0];
    const target =
      blocker ?? a.findings.find((f) => f.source === "rule" && f.status === "open")!.id;
    const put = await fetch(`${base}/api/analyses/${a.id}/overrides/${target}`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ note: "checked by a person" }),
    });
    expect(put.status).toBe(200);
    const after = (await (await fetch(`${base}/api/analyses/${a.id}`)).json()) as {
      rundown?: unknown;
    };
    expect(after.rundown).toBeUndefined();
  });

  it("the shipped demo config asks for the rundown only", async () => {
    const { readFileSync } = await import("node:fs");
    const { ModelsConfigSchema } = await import("@yuniro/engine");
    const raw = JSON.parse(readFileSync(join(repo, "config", "models.demo.json"), "utf8"));
    expect(ModelsConfigSchema.parse(raw).hostedDemo?.tasks).toEqual(["rundown"]);
  });
});

describe("the demo samples are available without the AI too", () => {
  async function plainDemo(extraApp: Record<string, unknown>) {
    const root = await mkdtemp(join(tmpdir(), "yuniro-plaindemo-"));
    temps.push(root);
    await cp(join(repo, "config"), join(root, "config"), { recursive: true });
    await cp(join(repo, "fixtures", "demo"), join(root, "demo-samples"), { recursive: true });
    const app = JSON.parse(await readFile(join(root, "config", "app.json"), "utf8"));
    await writeFile(join(root, "config", "app.json"), JSON.stringify({ ...app, ...extraApp }));
    const r = await startServer({
      root,
      overrides: { server: { port: 0 } },
      log: (e) => void logs.push(e),
    });
    running.push(r);
    return { r, base: `http://127.0.0.1:${r.port}` };
  }

  it("offers the samples when the settings name a samples folder, says the AI is off, and never calls a model", async () => {
    const { seen } = await startFake();
    const { base } = await plainDemo({ demoSamplesDir: "demo-samples" });
    const samples = (await (await fetch(base + "/api/demo-samples")).json()) as Array<{
      id: string;
      html: string;
      subject?: string;
      preheader?: string;
    }>;
    expect(samples.map((s) => s.id)).toEqual(["order-update", "spring-sale"]);
    const health = (await (await fetch(base + "/api/health")).json()) as { aiDemo: boolean };
    expect(health.aiDemo).toBe(false);
    const s = samples.find((x) => x.id === "spring-sale")!;
    const a = await analyse(base, { html: s.html, subject: s.subject!, preheader: s.preheader! });
    expect(a.stages.llm?.state).toBe("skipped");
    expect(a.findings.every((f) => f.source === "rule")).toBe(true);
    expect(seen.count).toBe(0);
  });

  it("offers none when no folder is named (the shipped settings), and a missing folder is a warning, not a crash", async () => {
    const none = await plainDemo({});
    expect(await (await fetch(none.base + "/api/demo-samples")).json()).toEqual([]);
    logs.length = 0;
    const missing = await plainDemo({ demoSamplesDir: "not-there" });
    expect(await (await fetch(missing.base + "/api/demo-samples")).json()).toEqual([]);
    expect(logs.some((l) => l.event === "warning" && /sample/i.test(String(l.message)))).toBe(true);
  });

  it("refuses a samples folder that is a path trick", async () => {
    for (const bad of ["../x", "/abs", "a/../../b", ""]) {
      const root = await mkdtemp(join(tmpdir(), "yuniro-plaindemo-"));
      temps.push(root);
      await cp(join(repo, "config"), join(root, "config"), { recursive: true });
      const app = JSON.parse(await readFile(join(root, "config", "app.json"), "utf8"));
      await writeFile(
        join(root, "config", "app.json"),
        JSON.stringify({ ...app, demoSamplesDir: bad }),
      );
      await expect(
        startServer({ root, log: () => undefined, overrides: { server: { port: 0 } } }),
        bad,
      ).rejects.toThrow(/demoSamplesDir|folder/i);
    }
  });

  it("with the AI on, health says so", async () => {
    const { baseUrl } = await startFake();
    const r = await go(await demoRoot(baseUrl), true);
    const health = (await (await fetch(`http://127.0.0.1:${r.port}/api/health`)).json()) as {
      aiDemo: boolean;
    };
    expect(health.aiDemo).toBe(true);
  });
});
