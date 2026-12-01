import { isApexHost } from "../checks/url.js";
import type { LinkResult } from "../schema/index.js";
import { createMemoryLinkCache, type LinkCache } from "./cache.js";
import { classifyOutcome, REDIRECT_LIMIT } from "./classify.js";
import { fetchLink, type FetchResult } from "./fetch.js";
import { createLimiter } from "./limiter.js";
import type { AddressPolicy } from "./ssrf.js";
import { createHttpTransport, type Transport } from "./transport.js";
import type { LinkChecker } from "./types.js";

/**
 * Live mode (opt-in): real HEAD and GET requests, under the limits and safety rules of SPEC
 * section 9. The only way to reach this code is `linkCheck.mode: "live"` with the egress
 * acknowledgement; the shipped configuration never does.
 */

export interface LiveCheckerOptions {
  transport?: Transport;
  /** Only tests pass this (to reach a loopback server). The product always uses the strict policy. */
  addressPolicy?: AddressPolicy;
  allowedPorts?: readonly number[];
  timeoutMs?: number;
  maxBytes?: number;
  redirectLimit?: number;
  concurrency?: number;
  perHost?: number;
  perHostDelayMs?: number;
  /** Hard stop for a whole run: unfinished links become "unverified (timeout)". */
  deadlineMs?: number;
  cache?: LinkCache;
  cacheTtlMs?: number;
}

const hostOf = (url: string): string => {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return url;
  }
};

/** Cached results: ok, ok-redirect, and a 4xx or missing-name broken. A 5xx may be transient. */
const cacheable = (r: LinkResult): boolean =>
  r.state === "ok" ||
  r.state === "ok-redirect" ||
  (r.state === "broken" && (r.status === undefined || r.status < 500));

export function createLiveChecker(options: LiveCheckerOptions = {}): LinkChecker {
  const transport =
    options.transport ??
    createHttpTransport(options.addressPolicy ? { addressPolicy: options.addressPolicy } : {});
  const cfg = {
    timeoutMs: options.timeoutMs ?? 4000,
    maxBytes: options.maxBytes ?? 256 * 1024,
    redirectLimit: options.redirectLimit ?? REDIRECT_LIMIT,
    concurrency: options.concurrency ?? 16,
    perHost: options.perHost ?? 2,
    perHostDelayMs: options.perHostDelayMs ?? 20,
    deadlineMs: options.deadlineMs ?? 30_000,
    cacheTtlMs: options.cacheTtlMs ?? 3_600_000,
  };
  const cache = options.cache ?? createMemoryLinkCache();
  const limiter = createLimiter({
    global: cfg.concurrency,
    perHost: cfg.perHost,
    perHostDelayMs: cfg.perHostDelayMs,
  });

  return {
    mode: "live",
    async check(requests, opts) {
      const ctl = new AbortController();
      const onCallerAbort = (): void => ctl.abort();
      if (opts?.signal) {
        if (opts.signal.aborted) ctl.abort();
        else opts.signal.addEventListener("abort", onCallerAbort, { once: true });
      }
      const deadline = setTimeout(() => ctl.abort(), cfg.deadlineMs);

      const deps = {
        transport,
        timeoutMs: cfg.timeoutMs,
        maxBytes: cfg.maxBytes,
        redirectLimit: cfg.redirectLimit,
        signal: ctl.signal,
        ...(options.addressPolicy ? { policy: options.addressPolicy } : {}),
        ...(options.allowedPorts ? { allowedPorts: options.allowedPorts } : {}),
      };

      // one entry per distinct url; asking for the www probe anywhere asks for it
      const unique = new Map<string, boolean>();
      for (const r of requests) unique.set(r.url, (unique.get(r.url) ?? false) || r.checkWww);

      let evidence = false;
      const results = new Map<string, LinkResult>();
      const pending: Array<{ url: string; checkWww: boolean; fr: FetchResult }> = [];

      const run = async (url: string): Promise<FetchResult> => {
        const fr = await limiter.run(hostOf(url), () => fetchLink(url, deps));
        if (fr.networkEvidence) evidence = true;
        return fr;
      };

      const wwwUrl = (url: string): string | undefined => {
        try {
          const u = new URL(url);
          if (!isApexHost(u.hostname)) return undefined;
          u.hostname = `www.${u.hostname}`;
          return u.href;
        } catch {
          return undefined;
        }
      };

      /** Does the www host of an apex link work? true, false, or unknown (left unset). */
      const probeWww = async (result: LinkResult): Promise<LinkResult> => {
        const target = wwwUrl(result.url);
        if (!target) return result;
        const fr = await run(target);
        const err = fr.observation.error;
        const probed = classifyOutcome({ ...fr.observation, resolverHealthy: evidence });
        // "works" only when the page really answered: a redirect loop or a long chain is not proof
        if (!err && probed.state === "ok") return { ...result, wwwHostResolves: true };
        if (
          !err &&
          probed.state === "ok-redirect" &&
          fr.observation.hops.length <= cfg.redirectLimit
        )
          return { ...result, wwwHostResolves: true };
        // "does not exist" only for a name that is proven missing; a 404 or 5xx means it answers
        if (err?.kind === "dns-notfound" && probed.state === "broken")
          return { ...result, wwwHostResolves: false };
        return result;
      };

      const store = (result: LinkResult): void => {
        results.set(result.url, result);
        if (cacheable(result)) cache.set(result.url, result, cfg.cacheTtlMs);
        opts?.onResult?.(result);
      };

      try {
        await Promise.all(
          [...unique].map(async ([url, checkWww]) => {
            let result = cache.get(url);
            if (result) {
              const needsProbe =
                checkWww && result.wwwHostResolves === undefined && wwwUrl(url) !== undefined;
              if (!needsProbe) return store(result);
              return store(await probeWww(result));
            }
            const fr = await run(url);
            if (fr.observation.error?.kind === "dns-notfound") {
              pending.push({ url, checkWww, fr }); // judged once we know whether DNS works at all
              return;
            }
            result = classifyOutcome({ ...fr.observation, resolverHealthy: true });
            if (checkWww) result = await probeWww(result);
            store(result);
          }),
        );
        for (const p of pending) {
          let result = classifyOutcome({ ...p.fr.observation, resolverHealthy: evidence });
          if (p.checkWww) result = await probeWww(result);
          store(result);
        }
      } finally {
        clearTimeout(deadline);
        opts?.signal?.removeEventListener("abort", onCallerAbort);
      }

      const seen = new Set<string>();
      return requests.flatMap((r) => {
        if (seen.has(r.url)) return [];
        seen.add(r.url);
        const hit = results.get(r.url);
        return hit ? [hit] : [];
      });
    },
  };
}
