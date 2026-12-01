import { describe, expect, it } from "vitest";
import { decodeEntities } from "../checks/linkinfo.js";
import { createMemoryLinkCache } from "./cache.js";
import { classifyOutcome, type FetchObservation } from "./classify.js";
import { fetchLink } from "./fetch.js";
import { createLinkChecker } from "./index.js";
import { createLiveChecker } from "./live.js";
import { createLimiter } from "./limiter.js";
import { checkTarget, isForbiddenIp } from "./ssrf.js";
import { startTestServer } from "./test-server.js";
import {
  createHttpTransport,
  TransportError,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from "./transport.js";

/** Regression tests for the independent M3 security review. */

const resp = (status: number, extra: Partial<TransportResponse> = {}): TransportResponse => ({
  status,
  headers: {},
  body: "",
  truncated: false,
  ...extra,
});
const redirect = (location: string) => resp(301, { headers: { location } });

function scripted(map: Record<string, TransportResponse | TransportError>) {
  const calls: string[] = [];
  const transport: Transport = async (r: TransportRequest) => {
    const key = `${r.method} ${r.url.href}`;
    calls.push(key);
    const step = map[key];
    if (!step) throw new TransportError("other", `no script for ${key}`);
    if (step instanceof TransportError) throw step;
    return step;
  };
  return { transport, calls };
}

const obs = (extra: Partial<FetchObservation> = {}): FetchObservation => ({
  requestedUrl: "https://www.example.com/a",
  hops: [],
  finalUrl: "https://www.example.com/a",
  resolverHealthy: true,
  ...extra,
});
const fast = { perHostDelayMs: 0, timeoutMs: 1000 };

describe("review: www probe must not confirm a host that loops or fails", () => {
  const apex = "https://example.net/sale";
  const www = "https://www.example.net/sale";
  const apexDown = {
    [`HEAD ${apex}`]: resp(404),
    [`GET ${apex}`]: resp(404),
  };

  it("a www redirect loop does not set wwwHostResolves", async () => {
    const other = "https://www.example.net/other";
    const f = scripted({
      ...apexDown,
      [`HEAD ${www}`]: redirect(other),
      [`HEAD ${other}`]: redirect(www),
    });
    const [r] = await createLiveChecker({ transport: f.transport, ...fast }).check([
      { url: apex, checkWww: true },
    ]);
    expect(r!.wwwHostResolves).toBeUndefined();
  });

  it("a www 404 leaves wwwHostResolves unset (the host does answer); only a missing name says false", async () => {
    const f = scripted({ ...apexDown, [`HEAD ${www}`]: resp(404), [`GET ${www}`]: resp(404) });
    const [r] = await createLiveChecker({ transport: f.transport, ...fast }).check([
      { url: apex, checkWww: true },
    ]);
    expect(r!.wwwHostResolves).toBeUndefined();

    const g = scripted({
      ...apexDown,
      [`HEAD ${www}`]: new TransportError("dns-notfound", "x"),
      [`HEAD https://other.example.org/`]: resp(200),
    });
    const out = await createLiveChecker({ transport: g.transport, ...fast }).check([
      { url: "https://other.example.org/", checkWww: false },
      { url: apex, checkWww: true },
    ]);
    expect(out.find((x) => x.url === apex)!.wwwHostResolves).toBe(false);
  });
});

describe("review: transient 5xx are unverified, not blockers", () => {
  it("502, 503, 504 and 520-526 are unverified; 500 and 501 stay broken", () => {
    for (const s of [502, 503, 504, 520, 521, 522, 523, 524, 525, 526])
      expect(classifyOutcome(obs({ finalStatus: s })).state, String(s)).toBe("unverified");
    for (const s of [500, 501, 505])
      expect(classifyOutcome(obs({ finalStatus: s })).state, String(s)).toBe("broken");
  });

  it("any 5xx with Retry-After or a Cloudflare header is unverified", () => {
    expect(classifyOutcome(obs({ finalStatus: 500, headers: { "retry-after": "30" } })).state).toBe(
      "unverified",
    );
    expect(classifyOutcome(obs({ finalStatus: 500, headers: { "cf-ray": "abc" } })).state).toBe(
      "unverified",
    );
  });
});

describe("review: address list gaps", () => {
  it("refuses SIIT, site-local, ORCHID, documentation, SRv6 and 6to4 relay addresses", () => {
    for (const ip of [
      "::ffff:0:7f00:1",
      "::ffff:0:127.0.0.1",
      "fec0::1",
      "2001:20::1",
      "3fff::1",
      "5f00::1",
      "192.88.99.1",
    ])
      expect(isForbiddenIp(ip), ip).toBe(true);
    expect(isForbiddenIp("2606:4700:4700::1111")).toBe(false);
  });

  it("refuses a double trailing dot and bare internal names", () => {
    for (const u of ["http://LOCALHOST../", "http://metadata/", "http://intranet/"])
      expect(checkTarget(new URL(u)).ok, u).toBe(false);
    expect(checkTarget(new URL("https://www.example.com/")).ok).toBe(true);
  });
});

describe("review: the factory cannot widen the safety rules", () => {
  it("ignores an address policy or ports passed in by a caller", async () => {
    const server = await startTestServer((_q, res) => res.end("ok"));
    try {
      const checker = createLinkChecker({ mode: "live", acknowledgeEgress: true }, {
        addressPolicy: () => true,
        allowedPorts: [server.port],
      } as never);
      const [r] = await checker.check([{ url: `${server.origin}/`, checkWww: false }]);
      expect(r).toMatchObject({ state: "unverified", unverifiedReason: "blocked" });
      expect(server.hits).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("needs acknowledgeEgress to be exactly true, and rejects an unknown mode", () => {
    expect(() =>
      createLinkChecker({ mode: "live", acknowledgeEgress: "false" } as never),
    ).toThrow();
    expect(() => createLinkChecker({ mode: "banana", acknowledgeEgress: true } as never)).toThrow(
      /mode/i,
    );
  });
});

describe("review: fetcher refuses redirect targets before any request", () => {
  const deps = (transport: Transport) => ({
    transport,
    timeoutMs: 1000,
    maxBytes: 1000,
    redirectLimit: 5,
  });

  it("never calls the transport for a redirect to localhost, a bad port or a bad scheme", async () => {
    for (const target of [
      "http://localhost/admin",
      "https://www.example.org:22/",
      "ftp://www.example.org/x",
      "file:///etc/passwd",
      "http://169.254.169.254/latest",
    ]) {
      const f = scripted({ "HEAD https://www.example.com/a": redirect(target) });
      const r = await fetchLink("https://www.example.com/a", deps(f.transport));
      expect(r.observation.error?.kind, target).toBe("blocked");
      expect(f.calls, target).toEqual(["HEAD https://www.example.com/a"]);
    }
  });
});

describe("review: the real transport applies the guarded lookup", () => {
  it("a name that resolves to loopback is blocked and the server sees nothing", async () => {
    const server = await startTestServer((_q, res) => res.end("secret"));
    try {
      const transport = createHttpTransport();
      await expect(
        transport({
          url: new URL(`http://localhost:${server.port}/`),
          method: "GET",
          timeoutMs: 2000,
          maxBytes: 1000,
        }),
      ).rejects.toMatchObject({ kind: "blocked" });
      expect(server.hits).toHaveLength(0);
    } finally {
      await server.close();
    }
  });

  it("strips credentials itself, even if the caller did not", async () => {
    const server = await startTestServer((_q, res) => res.end("ok"));
    try {
      const transport = createHttpTransport({ addressPolicy: () => true });
      await transport({
        url: new URL(`http://user:pw@127.0.0.1:${server.port}/`),
        method: "GET",
        timeoutMs: 2000,
        maxBytes: 1000,
      });
      expect(server.hits[0]!.headers.authorization).toBeUndefined();
    } finally {
      await server.close();
    }
  });
});

describe("review: bounded memory on a long-lived server", () => {
  it("the cache evicts the oldest entries beyond its size cap", () => {
    const cache = createMemoryLinkCache({ maxEntries: 3 });
    const r = (u: string) => ({
      url: u,
      state: "ok" as const,
      chain: [],
      domainChanged: false,
      httpsDowngrade: false,
    });
    for (const u of ["a", "b", "c", "d"]) cache.set(u, r(u), 60_000);
    expect(cache.get("a")).toBeUndefined();
    expect(cache.get("d")).toBeDefined();
  });

  it("5xx results are not cached, so a transient outage is retried next time", async () => {
    const cache = createMemoryLinkCache();
    let n = 0;
    const transport: Transport = async () => {
      n++;
      return resp(500);
    };
    const c = createLiveChecker({ transport, cache, ...fast });
    const req = [{ url: "https://www.example.com/x", checkWww: false }];
    const first = await c.check(req);
    expect(first[0]!.state).toBe("broken");
    const before = n;
    await c.check(req);
    expect(n).toBeGreaterThan(before);
  });

  it("the limiter forgets idle hosts", async () => {
    const lim = createLimiter({ global: 4, perHost: 2, perHostDelayMs: 0 });
    for (let i = 0; i < 50; i++) await lim.run(`h${i}.example.com`, async () => i);
    expect(lim.trackedHosts()).toBeLessThanOrEqual(1);
  });
});

describe("review: entity decoding matches a browser", () => {
  it("decodes numeric and named ampersand and apostrophe forms", () => {
    expect(decodeEntities("a?x=1&#38;y=2&#x26;z=3&apos;")).toBe("a?x=1&y=2&z=3'");
  });
});
