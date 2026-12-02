import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { BrandConfigSchema, PlatformProfileSchema, sfmcProfile } from "@yuniro/engine";
import { createOffChecker } from "@yuniro/engine/network";
import { startServer, type Running } from "./main.js";
import { createAnalysisService, inlineQueue, type JobQueue } from "./service.js";
import { createFileStorage } from "./storage/file.js";
import { createMemoryStorage } from "./storage/memory.js";

/**
 * The production seams of Phase 3: a second platform profile loaded from a file, a job queue the
 * pipeline runs through, a storage that can be swapped, and a completion hook. None of them may need a
 * change in packages/engine.
 */

const repo = process.cwd();
const running: Running[] = [];
const temps: string[] = [];
afterEach(async () => {
  for (const r of running.splice(0)) await r.close();
  for (const t of temps.splice(0)) await rm(t, { recursive: true, force: true });
});

const html =
  '<!DOCTYPE html><html lang="en"><head><title>t</title></head><body>' +
  "<p>Manage your account: %%profile_center_url%%</p>" +
  '<p><a href="https://www.example.com/a">Shop</a></p>' +
  '<p><a href="%%unsub_center_url%%">Unsubscribe</a> | 100 Sample Street, Springfield 12345</p></body></html>';

const brand = BrandConfigSchema.parse({ brand: "b" });
const generic = PlatformProfileSchema.parse({
  id: "generic",
  systemStrings: [],
  shorteners: ["bit.ly"],
  placeholderHrefs: ["tbd"],
  stagingLabels: ["staging"],
  exemptSchemes: ["mailto"],
  redirectFunctions: [],
});

function make(extra: Record<string, unknown> = {}) {
  return createAnalysisService({
    storage: createMemoryStorage({ ttlMs: 60_000 }),
    checker: createOffChecker(),
    brand,
    ...extra,
  });
}

describe("platform profiles", () => {
  it("lists the built-in SFMC profile first as the default, plus any loaded ones", () => {
    expect(make().listProfiles()).toEqual([{ id: "sfmc", isDefault: true }]);
    expect(make({ profiles: { generic } }).listProfiles()).toEqual([
      { id: "generic", isDefault: false },
      { id: "sfmc", isDefault: true },
    ]);
  });

  it("runs the checks under the chosen profile and records which one was used", async () => {
    const service = make({ profiles: { generic } });
    const run = async (profile?: string) => {
      const { id, done } = await service.create({ html, profile: profile ?? "sfmc", llm: false });
      await done;
      return service.get(id);
    };
    const sfmc = await run();
    const gen = await run("generic");
    expect(sfmc.input.profile).toBe("sfmc");
    expect(gen.input.profile).toBe("generic");
    const tokens = (a: typeof sfmc) =>
      a.findings.filter((f) => f.ruleId === "TOK-001" && f.status === "open");
    expect(tokens(sfmc)).toEqual([]); // a system string under SFMC
    expect(tokens(gen).length).toBeGreaterThan(0); // an unknown token under the generic profile
  });

  it("refuses an unknown profile with a plain 400", async () => {
    await expect(make().create({ html, profile: "braze", llm: false })).rejects.toMatchObject({
      status: 400,
      body: { error: "invalid_input", fields: ["profile"] },
    });
  });

  it("keeps using the session's profile when a person fixes something or asks for Auto fixes", async () => {
    const service = make({ profiles: { generic } });
    const page = html.replace(
      "<p>Manage your account: %%profile_center_url%%</p>",
      '<p><a href="">Nowhere</a></p>',
    );
    const { id, done } = await service.create({ html: page, profile: "generic", llm: false });
    await done;
    const offer = (await service.get(id)).guided.find((g) => g.ruleId === "LINK-003")!;
    const view = await service.proposeGuidedFix(id, offer.findingId, "https://www.example.com/x");
    await service.applyPatches(id, [view.id]);
    const after = await service.get(id);
    expect(after.input.profile).toBe("generic");
    await expect(service.autoFixes(id)).resolves.toBeDefined();
  });
});

describe("start-up loads every profile file", () => {
  async function copyOfConfig(): Promise<string> {
    const root = await mkdtemp(join(tmpdir(), "yuniro-profiles-"));
    temps.push(root);
    await cp(join(repo, "config"), join(root, "config"), { recursive: true });
    return root;
  }
  const go = async (root: string): Promise<Running> => {
    const r = await startServer({ root, overrides: { server: { port: 0 } }, log: () => undefined });
    running.push(r);
    return r;
  };

  it("loads the shipped generic profile next to SFMC, and serves the list over HTTP", async () => {
    const r = await go(repo);
    expect(r.service.listProfiles()).toEqual([
      { id: "generic", isDefault: false },
      { id: "sfmc", isDefault: true },
    ]);
    const list = (await (await fetch(`http://127.0.0.1:${r.port}/api/profiles`)).json()) as Array<{
      id: string;
    }>;
    expect(list.map((p) => p.id)).toEqual(["generic", "sfmc"]);
  });

  it("a new profile is just a new file: no code changes", async () => {
    const root = await copyOfConfig();
    await writeFile(
      join(root, "config", "profiles", "braze-eu.json"),
      JSON.stringify({ ...generic, id: "braze-eu", systemStrings: ["unsubscribe_url"] }),
    );
    const r = await go(root);
    expect(r.service.listProfiles().map((p) => p.id)).toEqual(["braze-eu", "generic", "sfmc"]);
    const { id, done } = await r.service.create({ html, profile: "braze-eu", llm: false });
    await done;
    expect((await r.service.get(id)).input.profile).toBe("braze-eu");
  });

  it("names the file when a profile is not valid, when its id does not match its file name, or when it tries to replace sfmc", async () => {
    for (const [file, body, expected] of [
      ["bad.json", { id: "bad", shorteners: "nope" }, /bad\.json/],
      ["one.json", { ...generic, id: "two" }, /one\.json.*id/i],
      ["sfmc.json", { ...generic, id: "sfmc" }, /sfmc\.json.*built in|reserved/i],
    ] as const) {
      const root = await copyOfConfig();
      await writeFile(join(root, "config", "profiles", file), JSON.stringify(body));
      await expect(
        startServer({ root, log: () => undefined, overrides: { server: { port: 0 } } }),
        file,
      ).rejects.toThrow(expected);
    }
  });

  it("starts without a profiles folder (SFMC only)", async () => {
    const root = await copyOfConfig();
    await rm(join(root, "config", "profiles"), { recursive: true, force: true });
    const r = await go(root);
    expect(r.service.listProfiles()).toEqual([{ id: "sfmc", isDefault: true }]);
  });
});

describe("the job queue", () => {
  /** A queue that holds every job until it is told to run them, as a real work queue would. */
  function manualQueue() {
    const jobs: Array<() => Promise<void>> = [];
    const resolvers: Array<{ ok: () => void; fail: (e: unknown) => void }> = [];
    const queue: JobQueue = {
      enqueue: (job) =>
        new Promise<void>((ok, fail) => {
          jobs.push(job);
          resolvers.push({ ok, fail });
        }),
    };
    return {
      queue,
      pending: () => jobs.length,
      async drain() {
        while (jobs.length > 0) {
          const job = jobs.shift()!;
          const r = resolvers.shift()!;
          await job().then(r.ok, r.fail);
        }
      },
    };
  }

  it("the default queue runs the job at once", async () => {
    let ran = false;
    await inlineQueue.enqueue(async () => void (ran = true));
    expect(ran).toBe(true);
  });

  it("does no work until the queue runs the job, then finishes exactly as it does inline", async () => {
    const q = manualQueue();
    const service = make({ queue: q.queue });
    const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
    expect(q.pending()).toBe(1);
    const early = await service.get(id);
    expect(early.stages.static.state).toBe("pending");
    expect(early.verdict.openBlockers).toEqual([]);
    await q.drain();
    await done;
    const late = await service.get(id);
    expect(late.stages.verdict.state).toBe("done");

    const inline = make();
    const b = await inline.create({ html, profile: "sfmc", llm: false });
    await b.done;
    const inlineResult = await inline.get(b.id);
    expect(late.findings.map((f) => f.ruleId)).toEqual(inlineResult.findings.map((f) => f.ruleId));
    expect(late.verdict).toEqual(inlineResult.verdict);
  });

  it("a queue that refuses the job marks the analysis failed instead of leaving it running forever", async () => {
    const service = make({
      queue: { enqueue: () => Promise.reject(new Error("queue is down")) } satisfies JobQueue,
    });
    const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
    await expect(done).resolves.toBeUndefined();
    const a = await service.get(id);
    expect(Object.values(a.stages).some((s) => s.state === "failed")).toBe(true);
    expect(service.isRunning(id)).toBe(false);
  });
});

describe("the same service over either store", () => {
  it.each(["memory", "file"] as const)(
    "%s: a full run, a fix and a read back give the same answers",
    async (kind) => {
      const dir = await mkdtemp(join(tmpdir(), "yuniro-seam-store-"));
      temps.push(dir);
      const storage =
        kind === "memory"
          ? createMemoryStorage({ ttlMs: 60_000 })
          : await createFileStorage({ dir, ttlMs: 60_000 });
      const service = createAnalysisService({ storage, checker: createOffChecker(), brand });
      const page = html.replace('href="https://www.example.com/a"', 'href=""');
      const { id, done } = await service.create({ html: page, profile: "sfmc", llm: false });
      await done;
      const offer = (await service.get(id)).guided.find((g) => g.ruleId === "LINK-003")!;
      const view = await service.proposeGuidedFix(id, offer.findingId, "https://www.example.com/x");
      await service.applyPatches(id, [view.id]);
      const a = await service.get(id);
      expect(a.currentHtml).toContain('<a href="https://www.example.com/x">Shop</a>');
      expect(a.appliedOrder).toEqual([view.id]);
      expect(a.stages.verdict.state).toBe("done");
    },
  );
});

describe("the completion hook", () => {
  it("is told once per finished analysis, with ids and counts only", async () => {
    const calls: Array<Record<string, unknown>> = [];
    const service = make({ onComplete: (s: Record<string, unknown>) => void calls.push(s) });
    const { id, done } = await service.create({
      html,
      subject: "A SECRET-SUBJECT line",
      preheader: "SECRET-PREHEADER",
      profile: "sfmc",
      llm: false,
    });
    await done;
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ id, brand: "b", profile: "sfmc" });
    expect(["go", "no-go"]).toContain(calls[0]!.verdict);
    expect(typeof calls[0]!.blockers).toBe("number");
    expect(typeof calls[0]!.warnings).toBe("number");
    const text = JSON.stringify(calls[0]);
    expect(text).not.toContain("SECRET");
    expect(text).not.toContain("<p>");
    expect(text).not.toContain("example.com");
  });

  it("a hook that throws or is slow never breaks or delays the analysis", async () => {
    const throwing = make({
      onComplete: () => {
        throw new Error("boom");
      },
    });
    const a = await throwing.create({ html, profile: "sfmc", llm: false });
    await expect(a.done).resolves.toBeUndefined();
    expect((await throwing.get(a.id)).stages.verdict.state).toBe("done");

    const rejecting = make({ onComplete: () => Promise.reject(new Error("later")) });
    const b = await rejecting.create({ html, profile: "sfmc", llm: false });
    await expect(b.done).resolves.toBeUndefined();
  });

  it("does nothing when no hook is set", async () => {
    const a = await make().create({ html, profile: "sfmc", llm: false });
    await expect(a.done).resolves.toBeUndefined();
  });

  describe("the drop folder, wired from config/app.json", () => {
    async function rootWith(hooks?: unknown): Promise<string> {
      const root = await mkdtemp(join(tmpdir(), "yuniro-hook-"));
      temps.push(root);
      await cp(join(repo, "config"), join(root, "config"), { recursive: true });
      const app = JSON.parse(await readFile(join(root, "config", "app.json"), "utf8"));
      if (hooks !== undefined) app.hooks = hooks;
      await writeFile(join(root, "config", "app.json"), JSON.stringify(app));
      return root;
    }
    const analyseOnce = async (root: string) => {
      const r = await startServer({
        root,
        overrides: { server: { port: 0 } },
        log: () => undefined,
      });
      running.push(r);
      const { id, done } = await r.service.create({
        html,
        subject: "SECRET-SUBJECT",
        profile: "sfmc",
        llm: false,
      });
      await done;
      return id;
    };

    it("is off by default: nothing is written anywhere", async () => {
      const root = await rootWith();
      await analyseOnce(root);
      expect(await readdir(root)).not.toContain("hook-drop");
    });

    it("writes one small JSON file per finished analysis into the named folder", async () => {
      const root = await rootWith({ dropFolder: "hook-drop" });
      const id = await analyseOnce(root);
      // the write runs in the background (a slow hook never delays an analysis), so wait for it
      let files: string[] = [];
      for (let i = 0; i < 100 && files.length === 0; i++) {
        files = await readdir(join(root, "hook-drop")).catch(() => []);
        if (files.length === 0) await new Promise((r) => setTimeout(r, 20));
      }
      expect(files).toEqual([`${id}.json`]);
      const text = await readFile(join(root, "hook-drop", files[0]!), "utf8");
      const body = JSON.parse(text) as Record<string, unknown>;
      expect(body).toMatchObject({ id, profile: "sfmc" });
      expect(text).not.toContain("SECRET");
      expect(text.length).toBeLessThan(1000);
    });

    it("refuses a drop folder that is not a plain folder name (no path tricks)", async () => {
      for (const bad of ["../out", "/abs/out", "a/../../b", ""]) {
        const root = await rootWith({ dropFolder: bad });
        await expect(
          startServer({ root, log: () => undefined, overrides: { server: { port: 0 } } }),
          bad,
        ).rejects.toThrow(/hooks|dropFolder|folder/i);
      }
    });

    it("keeps a folder that can not be written from breaking the analysis", async () => {
      const root = await rootWith({ dropFolder: "hook-drop" });
      await mkdir(join(root, "hook-drop"));
      await writeFile(join(root, "hook-drop", "blocker"), "x");
      // make the target path a file so the write fails
      await rm(join(root, "hook-drop"), { recursive: true, force: true });
      await writeFile(join(root, "hook-drop"), "i am a file, not a folder");
      const id = await analyseOnce(root);
      expect(id).toMatch(/^[0-9a-f]{32}$/);
    });
  });
});

void sfmcProfile;

describe("review fixes: the queue can not run a job twice or clobber a finished analysis", () => {
  it("a queue that delivers the job twice still runs the pipeline and the hook once", async () => {
    const calls: unknown[] = [];
    const service = make({
      onComplete: (s: unknown) => void calls.push(s),
      queue: {
        enqueue: async (job: () => Promise<void>) => {
          await job();
          await job(); // a retrying queue
        },
      } satisfies JobQueue,
    });
    const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
    await done;
    expect(calls).toHaveLength(1);
    const events = await service.events(id, 0);
    expect(events.filter((e) => e.event.type === "complete")).toHaveLength(1);
  });

  it("a queue that reports failure after the job already finished leaves the finished analysis alone", async () => {
    const service = make({
      queue: {
        enqueue: async (job: () => Promise<void>) => {
          await job();
          throw new Error("ack lost");
        },
      } satisfies JobQueue,
    });
    const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
    await expect(done).resolves.toBeUndefined();
    const a = await service.get(id);
    expect(a.stages.parse.state).toBe("done");
    expect(a.stages.verdict.state).toBe("done");
    const events = await service.events(id, 0);
    expect(events.filter((e) => e.event.type === "complete")).toHaveLength(1);
  });

  it("a queue that throws at once marks the analysis failed and does not leave it running", async () => {
    const service = make({
      queue: {
        enqueue: () => {
          throw new Error("no queue");
        },
      } satisfies JobQueue,
    });
    const { id, done } = await service.create({ html, profile: "sfmc", llm: false });
    await expect(done).resolves.toBeUndefined();
    expect(Object.values((await service.get(id)).stages).some((s) => s.state === "failed")).toBe(
      true,
    );
    expect(service.isRunning(id)).toBe(false);
  });
});

describe("review fixes: the drop folder can not be a project folder or a device name", () => {
  it.each([
    "config",
    "src",
    ".git",
    "node_modules",
    "apps",
    "packages",
    "docs",
    "CON",
    "nul",
    "COM1",
    "lpt2",
    ".hidden",
  ])("refuses %s", async (name) => {
    const root = await mkdtemp(join(tmpdir(), "yuniro-drop-"));
    temps.push(root);
    await cp(join(repo, "config"), join(root, "config"), { recursive: true });
    const app = JSON.parse(await readFile(join(root, "config", "app.json"), "utf8"));
    app.hooks = { dropFolder: name };
    await writeFile(join(root, "config", "app.json"), JSON.stringify(app));
    await expect(
      startServer({ root, log: () => undefined, overrides: { server: { port: 0 } } }),
    ).rejects.toThrow(/hooks|dropFolder|folder/i);
  });
});
