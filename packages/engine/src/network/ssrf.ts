/**
 * Server-side request forgery guard (SPEC section 9, "Fetcher safety"). The link fetcher requests
 * URLs taken from untrusted email content, so it must refuse private, loopback, link-local and
 * cloud-metadata addresses and every scheme but http(s), and re-check after every redirect and
 * after every DNS lookup. Everything here fails closed: anything it cannot parse is refused.
 */

/** Decides whether a resolved address may be connected to. `true` means allowed. */
export type AddressPolicy = (ip: string, host: string) => boolean;

export type TargetCheck = { ok: true } | { ok: false; reason: string };

export interface TargetOptions {
  /** Defaults to the strict policy. Only tests widen it (to reach a local test server). */
  policy?: AddressPolicy;
  allowedPorts?: readonly number[];
}

export const DEFAULT_ALLOWED_PORTS: readonly number[] = [80, 443, 8080, 8443];

function parseIpv4(s: string): number[] | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  return parts.every((p) => p <= 255) ? parts : null;
}

function forbiddenIpv4(p: readonly number[]): boolean {
  const [a, b, c] = p as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) ||
    a === 127 ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) || // 6to4 relay anycast
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  );
}

/** Parse an IPv6 text form (brackets and zone ids tolerated) into eight 16-bit groups. */
function parseIpv6(input: string): number[] | null {
  let s = input.replace(/^\[|\]$/g, "");
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  if (!s.includes(":")) return null;
  // an embedded dotted IPv4 tail becomes two groups
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const v4 = parseIpv4(tail[1] as string);
    if (!v4) return null;
    const hi = ((v4[0] as number) << 8) | (v4[1] as number);
    const lo = ((v4[2] as number) << 8) | (v4[3] as number);
    s = s.slice(0, s.length - (tail[1] as string).length) + hi.toString(16) + ":" + lo.toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const toGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const head = toGroups(halves[0] as string);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;
  const rest = toGroups(halves[1] as string);
  if (!rest) return null;
  const missing = 8 - head.length - rest.length;
  if (missing < 1) return null;
  return [...head, ...Array<number>(missing).fill(0), ...rest];
}

const v4Of = (hi: number, lo: number): number[] => [hi >> 8, hi & 255, lo >> 8, lo & 255];

function forbiddenIpv6(g: readonly number[]): boolean {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const allZeroTo = (n: number) => g.slice(0, n).every((x) => x === 0);
  // unspecified, loopback, and IPv4-compatible (::a.b.c.d): judge the embedded IPv4
  if (allZeroTo(6)) return forbiddenIpv4(v4Of(g6, g7));
  // IPv4-mapped ::ffff:a.b.c.d
  if (allZeroTo(5) && g5 === 0xffff) return forbiddenIpv4(v4Of(g6, g7));
  // IPv4-translated (SIIT) ::ffff:0:a.b.c.d
  if (allZeroTo(4) && g4 === 0xffff && g5 === 0) return forbiddenIpv4(v4Of(g6, g7));
  if ((g0 & 0xffc0) === 0xfec0) return true; // site-local fec0::/10 (deprecated)
  if (g0 === 0x2001 && (g1 & 0xfff0) === 0x20) return true; // ORCHID v2 2001:20::/28
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return true; // documentation 3fff::/20
  if (g0 === 0x5f00) return true; // SRv6 5f00::/16
  // NAT64 64:ff9b::/96 embeds an IPv4; the local-use /48 is refused outright
  if (g0 === 0x64 && g1 === 0xff9b)
    return g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 ? forbiddenIpv4(v4Of(g6, g7)) : true;
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if (g0 >> 8 === 0xff) return true; // multicast
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // documentation
  if (g0 === 0x2001 && g1 === 0) return true; // Teredo
  if (g0 === 0x2002) return forbiddenIpv4(v4Of(g1, g2)); // 6to4 embeds an IPv4
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true; // discard-only
  return false;
}

/** True when the literal IP must not be connected to. Unparseable input is refused. */
export function isForbiddenIp(ip: string): boolean {
  const s = ip.trim();
  const v4 = parseIpv4(s);
  if (v4) return forbiddenIpv4(v4);
  const v6 = parseIpv6(s);
  if (v6) return forbiddenIpv6(v6);
  return true;
}

export const strictAddressPolicy: AddressPolicy = (ip) => !isForbiddenIp(ip);

const INTERNAL_NAME = /(^|\.)(localhost|local|internal|localdomain|home\.arpa)$/;

/** Checks scheme, port and host before any socket is opened. DNS results are checked later. */
export function checkTarget(url: URL, options: TargetOptions = {}): TargetCheck {
  const policy = options.policy ?? strictAddressPolicy;
  const ports = options.allowedPorts ?? DEFAULT_ALLOWED_PORTS;
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    return { ok: false, reason: `Only http and https links are checked (not ${url.protocol}).` };
  }
  if (url.port !== "" && !ports.includes(Number(url.port))) {
    return {
      ok: false,
      reason: `Port ${url.port} is not a normal web port, so it is not checked.`,
    };
  }
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (host === "") return { ok: false, reason: "The link has no host." };
  const isLiteral = host.startsWith("[") || parseIpv4(host) !== null;
  if (isLiteral) {
    return policy(host, host)
      ? { ok: true }
      : { ok: false, reason: `${host} is a private or local address, so it is not checked.` };
  }
  // a public web host always has a dot; one-label names ("metadata", "intranet") are internal
  if (INTERNAL_NAME.test(host) || !host.includes(".")) {
    return { ok: false, reason: `${host} is a local or internal name, so it is not checked.` };
  }
  return { ok: true };
}
