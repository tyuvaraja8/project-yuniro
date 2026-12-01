import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileStorage } from "./file.js";
import { createMemoryStorage } from "./memory.js";
import type { Session, Storage } from "./types.js";

const stages = {
  parse: { state: "pending" },
  static: { state: "pending" },
  links: { state: "pending" },
  llm: { state: "pending" },
  verdict: { state: "pending" },
} as const;

const session = (id: string, createdAt = "2026-12-01T00:00:00.000Z"): Session => ({
  id,
  createdAt,
  input: { html: "<p>x</p>", profile: "sfmc", llmEnabled: false },
  stages: { ...stages },
  links: [],
  overrides: [],
  state: null,
  findings: [],
  verdict: null,
  ranking: [],
  complete: false,
});

const A = "a".repeat(32);
const B = "b".repeat(32);

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

type Factory = (clock: { now: number }, ttlMs: number) => Promise<Storage>;
const factories: Array<[string, Factory]> = [
  ["memory", async (c, ttlMs) => createMemoryStorage({ ttlMs, now: () => c.now })],
  [
    "file",
    async (c, ttlMs) => {
      const dir = await mkdtemp(join(tmpdir(), "yuniro-"));
      dirs.push(dir);
      return createFileStorage({ dir, ttlMs, now: () => c.now });
    },
  ],
];

describe.each(factories)("storage contract: %s", (name, make) => {
  const t0 = Date.parse("2026-12-01T00:00:00.000Z");

  it("stores and returns a session, and returns copies (no aliasing)", async () => {
    const s = await make({ now: t0 }, 60_000);
    await s.create(session(A));
    const got = await s.get(A);
    expect(got).toEqual(session(A));
    got!.input.html = "changed";
    expect((await s.get(A))!.input.html).toBe("<p>x</p>");
  });

  it("returns undefined for an unknown id, and tolerates a malformed id on read", async () => {
    const s = await make({ now: t0 }, 60_000);
    expect(await s.get(B)).toBeUndefined();
    expect(await s.get("../etc/passwd")).toBeUndefined();
    expect(await s.events("../x", 0)).toEqual([]);
  });

  it("save replaces the session", async () => {
    const s = await make({ now: t0 }, 60_000);
    await s.create(session(A));
    await s.save({ ...session(A), complete: true });
    expect((await s.get(A))!.complete).toBe(true);
  });

  it("numbers events from 1 without gaps and replays from any point", async () => {
    const s = await make({ now: t0 }, 60_000);
    await s.create(session(A));
    const seqs = [
      await s.append(A, { type: "stage", data: { name: "parse", state: "running" } }),
      await s.append(A, { type: "stage", data: { name: "parse", state: "done" } }),
      await s.append(A, { type: "complete", data: { elapsedMs: 5 } }),
    ];
    expect(seqs).toEqual([1, 2, 3]);
    expect((await s.events(A, 0)).map((e) => e.seq)).toEqual([1, 2, 3]);
    expect((await s.events(A, 2)).map((e) => e.event.type)).toEqual(["complete"]);
    expect(await s.events(A, 3)).toEqual([]);
  });

  it("serializes concurrent appends so the numbering stays gapless", async () => {
    const s = await make({ now: t0 }, 60_000);
    await s.create(session(A));
    const ev = { type: "complete", data: { elapsedMs: 1 } } as const;
    const seqs = await Promise.all(Array.from({ length: 20 }, () => s.append(A, ev)));
    expect([...seqs].sort((x, y) => x - y)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("forgets an analysis after the time-to-live, and purgeExpired reports the count", async () => {
    const clock = { now: t0 };
    const s = await make(clock, 1000);
    await s.create(session(A, new Date(t0).toISOString()));
    clock.now = t0 + 500;
    await s.create(session(B, new Date(clock.now).toISOString()));
    clock.now = t0 + 1200; // A expired, B not
    expect(await s.get(A)).toBeUndefined();
    expect(await s.get(B)).toBeDefined();
    expect(await s.purgeExpired()).toBe(0); // get already dropped A
    clock.now = t0 + 2000;
    expect(await s.purgeExpired()).toBe(1);
    expect(await s.get(B)).toBeUndefined();
  });

  it("reports its mode", async () => {
    const s = await make({ now: t0 }, 1000);
    expect(s.mode).toBe(name);
  });
});

describe("file store specifics", () => {
  it("purges every analysis on start but never touches other files in the directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yuniro-"));
    dirs.push(dir);
    const first = await createFileStorage({ dir, ttlMs: 60_000 });
    await first.create(session(A));
    await writeFile(join(dir, "notes.txt"), "keep me");
    await mkdir(join(dir, "not-an-id"));
    const second = await createFileStorage({ dir, ttlMs: 60_000 });
    expect(await second.get(A)).toBeUndefined();
    expect((await readdir(dir)).sort()).toEqual(["not-an-id", "notes.txt"]);
  });

  it("never writes outside its directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "yuniro-"));
    dirs.push(dir);
    const s = await createFileStorage({ dir, ttlMs: 60_000 });
    await expect(s.create(session("../../escape"))).rejects.toThrow(/id/i);
  });
});
