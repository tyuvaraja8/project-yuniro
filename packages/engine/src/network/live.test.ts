import { afterEach, describe, expect, it } from "vitest";
import { createMemoryLinkCache } from "./cache.js";
import { createLiveChecker } from "./live.js";
import { html, loopbackLiteralOnly, startTestServer, type TestServer } from "./test-server.js";
import {
  TransportError,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from "./transport.js";

const resp = (status: number, extra: Partial<TransportResponse> = {}): TransportResponse => ({
  status,
  headers: { "content-type": "application/pdf" },
  body: "",
  truncated: false,
  ...extra,
});
const req = (url: string, checkWww = false) => ({ url, checkWww });

/** Fake transport: answers by "METHOD url"; records calls and the peak concurrency per host. */
function fake(
  map: Record<
    string,
    TransportResponse | TransportError | ((r: TransportRequest) => Promise<TransportResponse>)
  >,
  delayMs = 0,
) {
  const calls: string[] = [];
  const active = new Map<string, number>();
  const peak = new Map<string, number>();
  const transport: Transport = async (r) => {
    const key = `${r.method} ${r.url.href}`;
    calls.push(key);
    const host = r.url.host;
    active.set(host, (active.get(host) ?? 0) + 1);
    peak.set(host, Math.max(peak.get(host) ?? 0, active.get(host) ?? 0));
    try {
      if (delayMs) await new Promise((res) => setTimeout(res, delayMs));
      const step = map[key];
      if (!step) throw new TransportError("other", `no script for ${key}`);
      if (typeof step === "function") return await step(r);
      if (step instanceof TransportError) throw step;
      return step;
    } finally {
      active.set(host, (active.get(host) ?? 1) - 1);
    }
  };
  return { transport, calls, peak };
}

const fast = { perHostDelayMs: 0, timeoutMs: 1000 };

describe("createLiveChecker: logic (fake transport)", () => {
  it("is in live mode", () => {
    expect(createLiveChecker({ transport: fake({}).transport }).mode).toBe("live");
  });

  it("checks a url once even when asked for it twice, and returns it once", async () => {
    const u = "https://www.example.com/a";
    const f = fake({ [`HEAD ${u}`]: resp(200) });
    const out = await createLiveChecker({ transport: f.transport, ...fast }).check([
      req(u),
      req(u),
    ]);
    expect(f.calls).toEqual([`HEAD ${u}`]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({ url: u, state: "ok", status: 200 });
  });

  it("answers from the cache on a second run, and does not cache unverified results", async () => {
    const good = "https://www.example.com/good";
    const slow = "https://www.example.com/slow";
    const f = fake({
      [`HEAD ${good}`]: resp(200),
      [`HEAD ${slow}`]: new TransportError("timeout", "t"),
    });
    const checker = createLiveChecker({
      transport: f.transport,
      cache: createMemoryLinkCache(),
      ...fast,
    });
    await checker.check([req(good), req(slow)]);
    const before = f.calls.length;
    const out = await checker.check([req(good), req(slow)]);
    const added = f.calls.slice(before);
    expect(added.every((c) => c.includes("/slow"))).toBe(true); // only the unverified one is re-requested
    expect(out.find((r) => r.url === good)?.state).toBe("ok");
  });

  it("probes the www host of an apex link and records whether it resolves", async () => {
    const apex = "https://example.net/sale";
    const www = "https://www.example.net/sale";
    const yes = fake({
      [`HEAD ${apex}`]: resp(404),
      [`GET ${apex}`]: resp(404),
      [`HEAD ${www}`]: resp(200),
    });
    const a = await createLiveChecker({ transport: yes.transport, ...fast }).check([
      req(apex, true),
    ]);
    expect(a[0]).toMatchObject({ state: "broken", wwwHostResolves: true });

    const no = fake({
      [`HEAD ${apex}`]: resp(404),
      [`GET ${apex}`]: resp(404),
      [`HEAD ${www}`]: resp(404),
      [`GET ${www}`]: resp(404),
    });
    const b = await createLiveChecker({ transport: no.transport, ...fast }).check([
      req(apex, true),
    ]);
    // the www host answered (404), so it exists: the field stays unset rather than claiming false
    expect(b[0]).toMatchObject({ state: "broken" });
    expect(b[0]!.wwwHostResolves).toBeUndefined();

    const unsure = fake({
      [`HEAD ${apex}`]: resp(404),
      [`GET ${apex}`]: resp(404),
      [`HEAD ${www}`]: new TransportError("timeout", "t"),
    });
    const c = await createLiveChecker({ transport: unsure.transport, ...fast }).check([
      req(apex, true),
    ]);
    expect(c[0]!.wwwHostResolves).toBeUndefined();
  });

  it("does not probe www unless asked", async () => {
    const apex = "https://example.net/sale";
    const f = fake({ [`HEAD ${apex}`]: resp(200) });
    await createLiveChecker({ transport: f.transport, ...fast }).check([req(apex, false)]);
    expect(f.calls).toEqual([`HEAD ${apex}`]);
  });

  it("calls a missing name broken only when some other link proved the network works", async () => {
    const gone = "https://nope.example.org/x";
    const fine = "https://www.example.com/a";
    const withWorking = fake({
      [`HEAD ${gone}`]: new TransportError("dns-notfound", "nx"),
      [`HEAD ${fine}`]: resp(200),
    });
    const a = await createLiveChecker({ transport: withWorking.transport, ...fast }).check([
      req(gone),
      req(fine),
    ]);
    expect(a.find((r) => r.url === gone)?.state).toBe("broken");

    const alone = fake({ [`HEAD ${gone}`]: new TransportError("dns-notfound", "nx") });
    const b = await createLiveChecker({ transport: alone.transport, ...fast }).check([req(gone)]);
    expect(b[0]).toMatchObject({ state: "unverified", unverifiedReason: "no-connection" });
  });

  it("with the whole network down, every link is unverified and none is broken", async () => {
    const urls = ["https://a.example.com/", "https://b.example.net/", "https://c.example.org/"];
    const f = fake(
      Object.fromEntries(urls.map((u) => [`HEAD ${u}`, new TransportError("dns-notfound", "nx")])),
    );
    const out = await createLiveChecker({ transport: f.transport, ...fast }).check(
      urls.map((u) => req(u)),
    );
    expect(out).toHaveLength(3);
    expect(out.every((r) => r.state === "unverified")).toBe(true);
  });

  it("streams each result as it is ready and delivers a missing-name result only at the end", async () => {
    const gone = "https://nope.example.org/x";
    const a = "https://www.example.com/a";
    const b = "https://www.example.com/b";
    const f = fake({
      [`HEAD ${gone}`]: new TransportError("dns-notfound", "nx"),
      [`HEAD ${a}`]: resp(200),
      [`HEAD ${b}`]: resp(200),
    });
    const seen: string[] = [];
    const out = await createLiveChecker({ transport: f.transport, ...fast }).check(
      [req(gone), req(a), req(b)],
      { onResult: (r) => seen.push(r.url) },
    );
    expect(seen).toHaveLength(3);
    expect(seen[2]).toBe(gone);
    expect(out.map((r) => r.url)).toEqual([gone, a, b]); // returned in request order
  });

  it("makes no request at all when already cancelled, and reports the links as unverified", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const f = fake({});
    const out = await createLiveChecker({ transport: f.transport, ...fast }).check(
      [req("https://www.example.com/a")],
      { signal: ctl.signal },
    );
    expect(f.calls).toEqual([]);
    expect(out[0]).toMatchObject({ state: "unverified", unverifiedReason: "timeout" });
  });

  it("stops at the overall deadline and reports unfinished links as unverified (timeout)", async () => {
    const hang = (r: TransportRequest) =>
      new Promise<TransportResponse>((_res, rej) =>
        r.signal?.addEventListener("abort", () => rej(new TransportError("timeout", "cancelled"))),
      );
    const u = "https://www.example.com/hang";
    const f = fake({ [`HEAD ${u}`]: hang });
    const start = Date.now();
    const out = await createLiveChecker({
      transport: f.transport,
      ...fast,
      timeoutMs: 60_000,
      deadlineMs: 150,
    }).check([req(u)]);
    expect(Date.now() - start).toBeLessThan(2000);
    expect(out[0]).toMatchObject({ state: "unverified", unverifiedReason: "timeout" });
  });

  it("never runs more than two requests at once against one host", async () => {
    const urls = Array.from({ length: 8 }, (_, i) => `https://www.example.com/p${i}`);
    const f = fake(Object.fromEntries(urls.map((u) => [`HEAD ${u}`, resp(200)])), 30);
    await createLiveChecker({ transport: f.transport, ...fast }).check(urls.map((u) => req(u)));
    expect(f.peak.get("www.example.com")).toBe(2);
  });

  it("refuses private and odd targets without calling the transport", async () => {
    const f = fake({});
    const out = await createLiveChecker({ transport: f.transport, ...fast }).check([
      req("http://10.0.0.1/"),
      req("http://localhost/"),
      req("http://www.example.com:22/"),
    ]);
    expect(f.calls).toEqual([]);
    expect(out.every((r) => r.state === "unverified" && r.unverifiedReason === "blocked")).toBe(
      true,
    );
  });
});

describe("createLiveChecker against a local scripted server", () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });

  const make = async (extra: Parameters<typeof createLiveChecker>[0] = {}) => {
    server = await startTestServer((rq, res) => {
      const path = (rq.url ?? "/").split("?")[0];
      const page = (
        s: number,
        body: string,
        h: Record<string, string> = { "Content-Type": "text/html" },
      ) => {
        res.writeHead(s, h);
        res.end(rq.method === "HEAD" ? undefined : body);
      };
      switch (path) {
        case "/ok":
          return page(200, html("Spring Sale"));
        case "/missing":
          return page(404, html("Gone"));
        case "/boom":
          return page(500, "Internal Server Error");
        case "/challenge":
          return page(503, "<title>Just a moment...</title>", {
            "Content-Type": "text/html",
            "cf-mitigated": "challenge",
          });
        case "/ratelimit":
          return page(429, "slow down");
        case "/nohead":
          return rq.method === "HEAD" ? page(405, "") : page(200, html("No Head"));
        case "/soft404":
          return page(200, html("Page not found"));
        case "/pdf":
          return page(200, "%PDF", { "Content-Type": "application/pdf" });
        case "/r1":
          return page(301, "", { Location: "/r2" });
        case "/r2":
          return page(302, "", { Location: "/ok" });
        case "/loop1":
          return page(302, "", { Location: "/loop2" });
        case "/loop2":
          return page(302, "", { Location: "/loop1" });
        case "/to-localhost":
          return page(302, "", { Location: `http://localhost:${server!.port}/ok` });
        case "/big":
          res.writeHead(200, { "Content-Type": "text/html" });
          return void res.end("x".repeat(3_000_000));
        case "/slow":
          return; // never answers
        default:
          return page(200, html("Default"));
      }
    });
    return createLiveChecker({
      addressPolicy: loopbackLiteralOnly,
      allowedPorts: [server.port],
      perHostDelayMs: 0,
      timeoutMs: 400,
      ...extra,
    });
  };
  const u = (p: string) => `${server!.origin}${p}`;

  it("classifies a table of real responses", async () => {
    const checker = await make();
    const paths = [
      "/ok",
      "/missing",
      "/boom",
      "/challenge",
      "/ratelimit",
      "/nohead",
      "/soft404",
      "/pdf",
      "/slow",
      "/big",
    ];
    const out = await checker.check(paths.map((p) => req(u(p))));
    const by = Object.fromEntries(out.map((r) => [r.url.replace(server!.origin, ""), r]));
    expect(by["/ok"]).toMatchObject({
      state: "ok",
      status: 200,
      landing: { title: "Spring Sale", soft404: false },
    });
    expect(by["/missing"]).toMatchObject({ state: "broken", status: 404 });
    expect(by["/boom"]).toMatchObject({ state: "broken", status: 500 });
    expect(by["/challenge"]).toMatchObject({
      state: "unverified",
      unverifiedReason: "bot-protection",
    });
    expect(by["/ratelimit"]).toMatchObject({
      state: "unverified",
      unverifiedReason: "bot-protection",
    });
    expect(by["/nohead"]).toMatchObject({ state: "ok", status: 200 });
    expect(by["/soft404"]).toMatchObject({ state: "ok", landing: { soft404: true } });
    expect(by["/pdf"]).toMatchObject({ state: "ok", status: 200 });
    expect(by["/slow"]).toMatchObject({ state: "unverified", unverifiedReason: "timeout" });
    expect(by["/big"]).toMatchObject({ state: "ok", status: 200 });
  });

  it("follows a same-host chain and records every hop", async () => {
    const checker = await make();
    const [r] = await checker.check([req(u("/r1"))]);
    expect(r).toMatchObject({
      state: "ok",
      status: 200,
      chain: [u("/r2"), u("/ok")],
      domainChanged: false,
    });
    expect(r!.resolvedUrl).toBe(u("/ok"));
  });

  it("reports a redirect loop as ok-redirect, never broken", async () => {
    const checker = await make();
    const [r] = await checker.check([req(u("/loop1"))]);
    expect(r!.state).toBe("ok-redirect");
  });

  it("refuses a redirect to localhost and never follows it", async () => {
    const checker = await make();
    const [r] = await checker.check([req(u("/to-localhost"))]);
    expect(r).toMatchObject({ state: "unverified", unverifiedReason: "blocked" });
    expect(server!.hits.some((h) => h.url === "/ok")).toBe(false);
  });

  it("never sends cookies, credentials or compression to any host", async () => {
    const checker = await make();
    await checker.check(["/ok", "/r1", "/missing"].map((p) => req(u(p))));
    expect(server!.hits.length).toBeGreaterThan(3);
    for (const hit of server!.hits) {
      expect(hit.headers.cookie).toBeUndefined();
      expect(hit.headers.authorization).toBeUndefined();
      expect(hit.headers["accept-encoding"]).toBe("identity");
    }
  });

  it("with the default policy a loopback server is refused and receives nothing", async () => {
    const strict = await make({ addressPolicy: undefined as never });
    const checker = createLiveChecker({
      perHostDelayMs: 0,
      timeoutMs: 400,
      allowedPorts: [server!.port],
    });
    void strict;
    const [r] = await checker.check([req(u("/ok"))]);
    expect(r).toMatchObject({ state: "unverified", unverifiedReason: "blocked" });
    expect(server!.hits).toHaveLength(0);
  });

  it("checks 60 links in well under the five second target (AC-2)", async () => {
    const checker = await make({ perHostDelayMs: 20 });
    const urls = Array.from({ length: 60 }, (_, i) => req(u(`/pdf?n=${i}`)));
    const start = Date.now();
    const out = await checker.check(urls);
    expect(Date.now() - start).toBeLessThan(4000);
    expect(out).toHaveLength(60);
    expect(out.every((r) => r.state === "ok")).toBe(true);
    expect(server!.maxConcurrent).toBeLessThanOrEqual(2);
  });
});
