import { appendFile, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { StreamEvent } from "@yuniro/engine";
import { ID_PATTERN, type LoggedEvent, type Session, type Storage } from "./types.js";

export interface FileStorageOptions {
  /** The operator's data directory; only analysis folders inside it are ever touched. */
  dir: string;
  ttlMs: number;
  now?: () => number;
}

const isMissing = (e: unknown): boolean => (e as NodeJS.ErrnoException)?.code === "ENOENT";

const LOCKED = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Replace a file by renaming a finished temp file over it. On Windows that can fail for a moment
 * when antivirus or the indexer is reading the target, so a lock error is tried again a few times
 * (about 150 ms in all) before it is reported.
 */
export async function renameWithRetry(
  rename: (from: string, to: string) => Promise<void>,
  from: string,
  to: string,
  options: { wait?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  const wait = options.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code;
      if (attempt >= 5 || code === undefined || !LOCKED.has(code)) throw e;
      await wait(10 * (attempt + 1));
    }
  }
}

/**
 * The optional local store: one folder per analysis (`session.json` and an `events.ndjson` log)
 * under the configured directory. Every analysis is purged on start, and expired ones are dropped
 * as they are read. Writes are atomic (temp file then rename).
 */
export async function createFileStorage(options: FileStorageOptions): Promise<Storage> {
  const now = options.now ?? Date.now;
  await mkdir(options.dir, { recursive: true });

  const folder = (id: string): string => {
    if (!ID_PATTERN.test(id)) throw new Error("Invalid analysis id.");
    return join(options.dir, id);
  };

  // purge on start: only folders whose names are analysis ids
  for (const name of await readdir(options.dir)) {
    if (ID_PATTERN.test(name)) await rm(join(options.dir, name), { recursive: true, force: true });
  }

  // per-analysis write queues keep appends and saves in order
  const queues = new Map<string, Promise<unknown>>();
  const serial = <T>(id: string, task: () => Promise<T>): Promise<T> => {
    const run = (queues.get(id) ?? Promise.resolve()).then(task, task);
    queues.set(
      id,
      run.catch(() => undefined),
    );
    return run;
  };

  const writeSession = async (s: Session): Promise<void> => {
    const dir = folder(s.id);
    const tmp = join(dir, `session.json.${process.pid}.tmp`);
    await writeFile(tmp, JSON.stringify(s), "utf8");
    await renameWithRetry(rename, tmp, join(dir, "session.json"));
  };

  /** The session, undefined when there is none, or "corrupt" when the file cannot be understood. */
  const readSession = async (id: string): Promise<Session | undefined | "corrupt"> => {
    if (!ID_PATTERN.test(id)) return undefined;
    try {
      const parsed: unknown = JSON.parse(await readFile(join(folder(id), "session.json"), "utf8"));
      const p = parsed as Partial<Session> | null;
      return p !== null && typeof p === "object" && p.id === id && typeof p.createdAt === "string"
        ? (parsed as Session)
        : "corrupt";
    } catch (e) {
      if (isMissing(e)) return undefined;
      if (e instanceof SyntaxError) return "corrupt";
      throw e;
    }
  };

  const readLog = async (id: string): Promise<LoggedEvent[]> => {
    if (!ID_PATTERN.test(id)) return [];
    try {
      const text = await readFile(join(folder(id), "events.ndjson"), "utf8");
      // a half-written or damaged line is skipped, never fatal
      return text
        .split("\n")
        .filter((l) => l !== "")
        .flatMap((l) => {
          try {
            return [JSON.parse(l) as LoggedEvent];
          } catch {
            return [];
          }
        });
    } catch (e) {
      if (isMissing(e)) return [];
      throw e;
    }
  };

  const nextSeq = new Map<string, number>();
  const expired = (s: Session): boolean => now() >= Date.parse(s.createdAt) + options.ttlMs;
  const remove = (id: string): Promise<void> => {
    nextSeq.delete(id);
    return rm(folder(id), { recursive: true, force: true }).then(() => undefined);
  };

  return {
    mode: "file",
    create: (session) =>
      serial(session.id, async () => {
        await mkdir(folder(session.id), { recursive: true });
        await writeSession(session);
        await writeFile(join(folder(session.id), "events.ndjson"), "", "utf8");
        nextSeq.set(session.id, 1);
      }),
    async get(id) {
      const s = await readSession(id);
      if (!s) return undefined;
      if (s === "corrupt") {
        await serial(id, () => remove(id));
        return undefined;
      }
      if (expired(s)) {
        await serial(id, () => remove(id));
        return undefined;
      }
      return s;
    },
    save: (session) => serial(session.id, () => writeSession(session)),
    append: (id, event: StreamEvent) =>
      serial(id, async () => {
        let seq = nextSeq.get(id);
        if (seq === undefined) {
          seq = Math.max(0, ...(await readLog(id)).map((e) => e.seq)) + 1;
        }
        nextSeq.set(id, seq + 1);
        await appendFile(
          join(folder(id), "events.ndjson"),
          JSON.stringify({ seq, event } satisfies LoggedEvent) + "\n",
          "utf8",
        );
        return seq;
      }),
    async events(id, afterSeq) {
      if (!ID_PATTERN.test(id)) return [];
      // read in line with writes, so a reader never sees a half-written line
      return serial(id, async () => (await readLog(id)).filter((e) => e.seq > afterSeq));
    },
    async purgeExpired() {
      let n = 0;
      for (const name of await readdir(options.dir)) {
        if (!ID_PATTERN.test(name)) continue;
        const s = await readSession(name);
        if (s === "corrupt" || (s && expired(s))) {
          await serial(name, () => remove(name));
          n++;
        }
      }
      return n;
    },
  };
}
