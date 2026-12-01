import type { LinkResult } from "../schema/index.js";

/**
 * Link-result cache (SPEC section 9): repeated URLs and re-runs after a fix cost no extra
 * requests. This is the minimal interface the checker needs; the storage layer (M4) can back it
 * with its own store. Instances are independent: there is no module-level state.
 */
export interface LinkCache {
  get(key: string): LinkResult | undefined;
  set(key: string, value: LinkResult, ttlMs: number): void;
}

export function createMemoryLinkCache(
  options: { now?: () => number; maxEntries?: number } = {},
): LinkCache {
  const now = options.now ?? Date.now;
  const maxEntries = options.maxEntries ?? 5000;
  const entries = new Map<string, { value: LinkResult; expires: number }>();
  return {
    get(key) {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (now() >= hit.expires) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value, ttlMs) {
      entries.delete(key);
      entries.set(key, { value, expires: now() + ttlMs });
      // a Map iterates in insertion order, so the first key is the oldest
      while (entries.size > maxEntries) entries.delete(entries.keys().next().value as string);
    },
  };
}
