/**
 * Concurrency and politeness limits for live link checks (SPEC section 9): a global cap, a
 * per-host cap, and a short minimum gap between starts against the same host so bot protection is
 * not tripped. Tasks start in the order they were queued.
 */

export interface LimiterOptions {
  global: number;
  perHost: number;
  perHostDelayMs: number;
}

export interface Limiter {
  run<T>(hostKey: string, task: () => Promise<T>): Promise<T>;
  /** How many hosts the limiter still remembers (for tests). */
  trackedHosts(): number;
}

interface Item {
  key: string;
  start: () => void;
}

export function createLimiter(options: LimiterOptions): Limiter {
  const queue: Item[] = [];
  const hostActive = new Map<string, number>();
  const hostNext = new Map<string, number>();
  let active = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pump = (): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
    let wake: number | undefined;
    const now = Date.now();
    for (let i = 0; i < queue.length && active < options.global;) {
      const item = queue[i] as Item;
      if ((hostActive.get(item.key) ?? 0) >= options.perHost) {
        i++;
        continue;
      }
      const next = hostNext.get(item.key) ?? 0;
      if (now < next) {
        wake = wake === undefined ? next : Math.min(wake, next);
        i++;
        continue;
      }
      queue.splice(i, 1);
      hostNext.set(item.key, now + options.perHostDelayMs);
      item.start();
    }
    // forget hosts whose politeness gap has passed and that have nothing running
    for (const [k, t] of hostNext) if (t <= now && !hostActive.has(k)) hostNext.delete(k);
    if (wake !== undefined) timer = setTimeout(pump, Math.max(0, wake - Date.now()));
  };

  return {
    trackedHosts: () => new Set([...hostActive.keys(), ...hostNext.keys()]).size,
    run<T>(hostKey: string, task: () => Promise<T>): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        queue.push({
          key: hostKey,
          start: () => {
            active += 1;
            hostActive.set(hostKey, (hostActive.get(hostKey) ?? 0) + 1);
            task()
              .then(resolve, reject)
              .finally(() => {
                active -= 1;
                const left = (hostActive.get(hostKey) ?? 1) - 1;
                if (left <= 0) hostActive.delete(hostKey);
                else hostActive.set(hostKey, left);
                pump();
              });
          },
        });
        pump();
      });
    },
  };
}
