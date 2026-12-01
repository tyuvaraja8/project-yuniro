import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLimiter } from "./limiter.js";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function tracker() {
  const state = {
    active: 0,
    max: 0,
    perHost: new Map<string, number>(),
    perHostMax: new Map<string, number>(),
    starts: [] as Array<[string, number]>,
  };
  const task = (host: string, ms: number) => async () => {
    state.active += 1;
    state.max = Math.max(state.max, state.active);
    const h = (state.perHost.get(host) ?? 0) + 1;
    state.perHost.set(host, h);
    state.perHostMax.set(host, Math.max(state.perHostMax.get(host) ?? 0, h));
    state.starts.push([host, Date.now()]);
    await new Promise((r) => setTimeout(r, ms));
    state.active -= 1;
    state.perHost.set(host, (state.perHost.get(host) ?? 1) - 1);
    return host;
  };
  return { state, task };
}

describe("createLimiter", () => {
  it("never runs more than the global limit at once", async () => {
    const { state, task } = tracker();
    const limiter = createLimiter({ global: 4, perHost: 100, perHostDelayMs: 0 });
    const runs = Array.from({ length: 20 }, (_, i) => limiter.run(`h${i}`, task(`h${i}`, 50)));
    await vi.runAllTimersAsync();
    await Promise.all(runs);
    expect(state.max).toBe(4);
  });

  it("never runs more than the per-host limit against one host", async () => {
    const { state, task } = tracker();
    const limiter = createLimiter({ global: 16, perHost: 2, perHostDelayMs: 0 });
    const runs = Array.from({ length: 10 }, () =>
      limiter.run("a.example.com", task("a.example.com", 50)),
    );
    await vi.runAllTimersAsync();
    await Promise.all(runs);
    expect(state.perHostMax.get("a.example.com")).toBe(2);
  });

  it("lets different hosts run in parallel up to the global limit", async () => {
    const { state, task } = tracker();
    const limiter = createLimiter({ global: 16, perHost: 2, perHostDelayMs: 0 });
    const runs = Array.from({ length: 8 }, (_, i) => limiter.run(`h${i}`, task(`h${i}`, 50)));
    await vi.runAllTimersAsync();
    await Promise.all(runs);
    expect(state.max).toBe(8);
  });

  it("spaces out starts against the same host by the politeness delay", async () => {
    const { state, task } = tracker();
    const limiter = createLimiter({ global: 16, perHost: 5, perHostDelayMs: 100 });
    const runs = Array.from({ length: 4 }, () => limiter.run("a", task("a", 10)));
    await vi.runAllTimersAsync();
    await Promise.all(runs);
    const times = state.starts.map(([, t]) => t);
    for (let i = 1; i < times.length; i++)
      expect((times[i] as number) - (times[i - 1] as number)).toBeGreaterThanOrEqual(100);
  });

  it("returns each task's value and propagates its error without blocking the queue", async () => {
    const limiter = createLimiter({ global: 1, perHost: 1, perHostDelayMs: 0 });
    const bad = limiter.run("a", async () => {
      throw new Error("boom");
    });
    const good = limiter.run("a", async () => "fine");
    const caught = bad.catch((e: Error) => e.message);
    await vi.runAllTimersAsync();
    expect(await caught).toBe("boom");
    expect(await good).toBe("fine");
  });

  it("starts tasks in the order they were queued for the same host", async () => {
    const order: number[] = [];
    const limiter = createLimiter({ global: 1, perHost: 1, perHostDelayMs: 0 });
    const runs = [1, 2, 3].map((n) => limiter.run("a", async () => void order.push(n)));
    await vi.runAllTimersAsync();
    await Promise.all(runs);
    expect(order).toEqual([1, 2, 3]);
  });
});
