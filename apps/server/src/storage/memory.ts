import type { StreamEvent } from "@yuniro/engine";
import { ID_PATTERN, type LoggedEvent, type Session, type Storage } from "./types.js";

export interface MemoryStorageOptions {
  ttlMs: number;
  now?: () => number;
}

/** The default store: everything lives in this process and nothing is written to disk. */
export function createMemoryStorage(options: MemoryStorageOptions): Storage {
  const now = options.now ?? Date.now;
  const sessions = new Map<string, Session>();
  const logs = new Map<string, LoggedEvent[]>();

  const expired = (s: Session): boolean => now() >= Date.parse(s.createdAt) + options.ttlMs;
  const drop = (id: string): void => {
    sessions.delete(id);
    logs.delete(id);
  };

  return {
    mode: "memory",
    async create(session) {
      if (!ID_PATTERN.test(session.id)) throw new Error("Invalid analysis id.");
      sessions.set(session.id, structuredClone(session));
      logs.set(session.id, []);
    },
    async get(id) {
      const s = sessions.get(id);
      if (!s) return undefined;
      if (expired(s)) {
        drop(id);
        return undefined;
      }
      return structuredClone(s);
    },
    async save(session) {
      if (!sessions.has(session.id)) throw new Error("Unknown analysis.");
      sessions.set(session.id, structuredClone(session));
    },
    async append(id, event: StreamEvent) {
      const log = logs.get(id);
      if (!log) throw new Error("Unknown analysis.");
      const seq = log.length + 1;
      log.push({ seq, event: structuredClone(event) });
      return seq;
    },
    async events(id, afterSeq) {
      return structuredClone((logs.get(id) ?? []).filter((e) => e.seq > afterSeq));
    },
    async purgeExpired() {
      let n = 0;
      for (const [id, s] of sessions) {
        if (expired(s)) {
          drop(id);
          n++;
        }
      }
      return n;
    },
  };
}
