/** Small URL helpers for link rules. Offsets are indices into the string that was parsed. */

export interface ParsedUrl {
  scheme: "http" | "https";
  userinfo: string | null;
  /** Lowercase host; IPv6 keeps its brackets. */
  host: string;
  /** Offset of the host's first character. */
  hostStart: number;
  port: string | null;
  path: string;
  query: string | null;
  /** Offset of the first character after `?`, or -1. */
  queryStart: number;
  hash: string | null;
  /** Offset of the first character after `#`, or -1. */
  hashStart: number;
  /** Offset where the fragment (or end of string) begins, i.e. where a query may be appended. */
  endOfQuery: number;
}

const URL_RE = /^(https?):\/\/([^/?#]*)([^?#]*)(?:\?([^#]*))?(?:#([\s\S]*))?$/i;

export function parseHttpUrl(s: string): ParsedUrl | null {
  const m = URL_RE.exec(s);
  if (!m) return null;
  const scheme = (m[1] as string).toLowerCase() as "http" | "https";
  const authority = m[2] as string;
  const authStart = scheme.length + 3;
  const at = authority.lastIndexOf("@");
  const userinfo = at >= 0 ? authority.slice(0, at) : null;
  const hostPort = at >= 0 ? authority.slice(at + 1) : authority;
  const hostStart = authStart + (at >= 0 ? at + 1 : 0);
  let host = hostPort;
  let port: string | null = null;
  const bracket = hostPort.startsWith("[") ? hostPort.indexOf("]") : -1;
  if (bracket >= 0) {
    host = hostPort.slice(0, bracket + 1);
    const rest = hostPort.slice(bracket + 1);
    if (rest.startsWith(":")) port = rest.slice(1);
  } else {
    const colon = hostPort.lastIndexOf(":");
    if (colon >= 0) {
      host = hostPort.slice(0, colon);
      port = hostPort.slice(colon + 1);
    }
  }
  const pathStart = authStart + authority.length;
  const path = m[3] as string;
  const query = m[4] ?? null;
  const hash = m[5] ?? null;
  const queryStart = query === null ? -1 : pathStart + path.length + 1;
  const hashStart =
    hash === null ? -1 : pathStart + path.length + (query === null ? 0 : query.length + 1) + 1;
  const endOfQuery = hash === null ? s.length : hashStart - 1;
  return {
    scheme,
    userinfo,
    host: host.toLowerCase(),
    hostStart,
    port,
    path,
    query,
    queryStart,
    hash,
    hashStart,
    endOfQuery,
  };
}

const TWO_LEVEL_SUFFIXES = new Set([
  "co.uk",
  "org.uk",
  "ac.uk",
  "gov.uk",
  "me.uk",
  "com.au",
  "net.au",
  "org.au",
  "co.nz",
  "co.jp",
  "co.in",
  "co.za",
  "com.br",
  "com.mx",
  "com.sg",
  "com.hk",
]);

export function isIpv4(host: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return m !== null && m.slice(1).every((p) => Number(p) <= 255);
}

const isIpLiteral = (host: string): boolean => isIpv4(host) || host.startsWith("[");

export function registrableDomain(host: string): string {
  if (isIpLiteral(host) || !host.includes(".")) return host;
  const labels = host.split(".");
  const last2 = labels.slice(-2).join(".");
  if (TWO_LEVEL_SUFFIXES.has(last2) && labels.length >= 3) return labels.slice(-3).join(".");
  return last2;
}

/** True only for a host with no subdomain at all (SPEC section 9, the www rule). */
export function isApexHost(host: string): boolean {
  if (isIpLiteral(host) || !host.includes(".")) return false;
  return registrableDomain(host) === host;
}

export function isPrivateOrInternalHost(host: string): boolean {
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (host.startsWith("[")) {
    const h = host.toLowerCase();
    return h === "[::1]" || h === "[::]" || /^\[(fc|fd|fe8|fe9|fea|feb)/.test(h);
  }
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m || !isIpv4(host)) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  return (
    a === 10 ||
    a === 127 ||
    a === 0 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

export function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        (cur[j - 1] as number) + 1,
        (prev[j] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length] as number;
}
