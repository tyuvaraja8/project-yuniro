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
    await rename(tmp, join(dir, "session.json"));
  };

  const readSession = async (id: string): Promise<Session | undefined> => {
    if (!ID_PATTERN.test(id)) return undefined;
    try {
      return JSON.parse(await readFile(join(folder(id), "session.json"), "utf8")) as Session;
    } catch (e) {
      if (isMissing(e)) return undefined;
      throw e;
    }
  };

  const readLog = async (id: string): Promise<LoggedEvent[]> => {
    if (!ID_PATTERN.test(id)) return [];
    try {
      const text = await readFile(join(folder(id), "events.ndjson"), "utf8");
      return text
        .split("\n")
        .filter((l) => l !== "")
        .map((l) => JSON.parse(l) as LoggedEvent);
    } catch (e) {
      if (isMissing(e)) return [];
      throw e;
    }
  };

  const expired = (s: Session): boolean => now() >= Date.parse(s.createdAt) + options.ttlMs;
  const remove = (id: string): Promise<void> =>
    rm(folder(id), { recursive: true, force: true }).then(() => undefined);

  return {
    mode: "file",
    create: (session) =>
      serial(session.id, async () => {
        await mkdir(folder(session.id), { recursive: true });
        await writeSession(session);
        await writeFile(join(folder(session.id), "events.ndjson"), "", "utf8");
      }),
    async get(id) {
      const s = await readSession(id);
      if (!s) return undefined;
      if (expired(s)) {
        await serial(id, () => remove(id));
        return undefined;
      }
      return s;
    },
    save: (session) => serial(session.id, () => writeSession(session)),
    append: (id, event: StreamEvent) =>
      serial(id, async () => {
        const seq = (await readLog(id)).length + 1;
        await appendFile(
          join(folder(id), "events.ndjson"),
          JSON.stringify({ seq, event } satisfies LoggedEvent) + "\n",
          "utf8",
        );
        return seq;
      }),
    async events(id, afterSeq) {
      return (await readLog(id)).filter((e) => e.seq > afterSeq);
    },
    async purgeExpired() {
      let n = 0;
      for (const name of await readdir(options.dir)) {
        if (!ID_PATTERN.test(name)) continue;
        const s = await readSession(name);
        if (s && expired(s)) {
          await serial(name, () => remove(name));
          n++;
        }
      }
      return n;
    },
  };
}
