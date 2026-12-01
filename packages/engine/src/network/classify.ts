import { registrableDomain } from "../checks/url.js";
import type { LinkResult } from "../schema/index.js";
import type { Landing } from "./landing.js";

/**
 * Turns what a fetch observed into a `LinkResult` (SPEC section 9, "Link states"). The rule that
 * matters most: anything we cannot be sure about is "unverified", never "broken". Only a confirmed
 * 4xx or 5xx, or a name that does not exist while DNS is proven to work, is broken.
 */

export const REDIRECT_LIMIT = 5;

export type FetchErrorKind =
  | "timeout"
  | "dns-notfound"
  | "dns-other"
  | "refused"
  | "reset"
  | "tls"
  | "blocked"
  | "too-many-redirects"
  | "other";

export interface FetchObservation {
  requestedUrl: string;
  /** Destinations visited after the requested URL, in order, ending at the last one. */
  hops: string[];
  finalUrl: string;
  finalStatus?: number;
  /** Lowercase header names. */
  headers?: Record<string, string>;
  /** The first bytes of the final response body, for challenge-page detection. */
  bodySnippet?: string;
  error?: { kind: FetchErrorKind };
  /** True when at least one request in this run got an answer, so a DNS miss is believable. */
  resolverHealthy: boolean;
  landing?: Landing;
}

const BROKEN_4XX = new Set([400, 404, 410]);
const CHALLENGE_BODY =
  /just a moment|captcha|attention required|enable javascript and cookies|access denied|verify you are (a )?human/i;

function isChallenge(o: FetchObservation): boolean {
  const h = o.headers ?? {};
  if ((h["cf-mitigated"] ?? "").toLowerCase() === "challenge") return true;
  if (h["x-datadome"] !== undefined || h["x-sucuri-id"] !== undefined) return true;
  return CHALLENGE_BODY.test(o.bodySnippet ?? "");
}

/**
 * Gateway errors, Cloudflare 52x and anything carrying Retry-After or a CDN header are routinely
 * transient or WAF-related, so they are not proof the page is dead (when unsure, do not block).
 */
function isTransient5xx(status: number, h: Record<string, string>): boolean {
  if (status === 502 || status === 503 || status === 504) return true;
  if (status >= 520 && status <= 526) return true;
  return (
    h["retry-after"] !== undefined ||
    h["cf-ray"] !== undefined ||
    (h["server"] ?? "").toLowerCase().includes("cloudflare")
  );
}

const host = (url: string): string => {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
};

function base(o: FetchObservation): Omit<LinkResult, "state"> {
  const visited = [o.requestedUrl, ...o.hops];
  let httpsDowngrade = false;
  for (let i = 1; i < visited.length; i++) {
    if (
      (visited[i - 1] as string).startsWith("https:") &&
      (visited[i] as string).startsWith("http:")
    ) {
      httpsDowngrade = true;
    }
  }
  const domainChanged =
    o.hops.length > 0 &&
    registrableDomain(host(o.requestedUrl)) !== registrableDomain(host(o.finalUrl));
  return {
    url: o.requestedUrl,
    ...(o.finalUrl !== o.requestedUrl ? { resolvedUrl: o.finalUrl } : {}),
    ...(o.finalStatus !== undefined ? { status: o.finalStatus } : {}),
    chain: o.hops,
    domainChanged,
    httpsDowngrade,
  };
}

const unverified = (
  b: Omit<LinkResult, "state">,
  reason: NonNullable<LinkResult["unverifiedReason"]>,
): LinkResult => ({
  ...b,
  state: "unverified",
  unverifiedReason: reason,
});

export function classifyOutcome(o: FetchObservation): LinkResult {
  const b = base(o);

  if (o.error) {
    switch (o.error.kind) {
      case "blocked":
        return unverified(b, "blocked");
      case "timeout":
        return unverified(b, "timeout");
      case "too-many-redirects":
        return { ...b, state: "ok-redirect" };
      case "dns-notfound":
        return o.resolverHealthy ? { ...b, state: "broken" } : unverified(b, "no-connection");
      default:
        return unverified(b, "no-connection");
    }
  }

  const status = o.finalStatus;
  if (status === undefined) return unverified(b, "no-connection");

  if (status >= 200 && status < 300) {
    const long = o.hops.length > REDIRECT_LIMIT;
    const state = b.domainChanged || b.httpsDowngrade || long ? "ok-redirect" : "ok";
    return { ...b, state, ...(o.landing ? { landing: o.landing } : {}) };
  }
  if (status >= 300 && status < 400) return unverified(b, "no-connection");
  if (status >= 400 && status < 500) {
    if (isChallenge(o)) return unverified(b, "bot-protection");
    return BROKEN_4XX.has(status) ? { ...b, state: "broken" } : unverified(b, "bot-protection");
  }
  if (status >= 500 && status < 600) {
    return isChallenge(o) || isTransient5xx(status, o.headers ?? {})
      ? unverified(b, "bot-protection")
      : { ...b, state: "broken" };
  }
  // non-standard codes such as 999 are anti-robot responses
  return unverified(b, status >= 600 ? "bot-protection" : "no-connection");
}
