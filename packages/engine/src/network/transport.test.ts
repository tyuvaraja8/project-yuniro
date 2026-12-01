import { afterEach, describe, expect, it } from "vitest";
import { startTestServer, loopbackLiteralOnly, type TestServer } from "./test-server.js";
import { TransportError, createGuardedLookup, createHttpTransport } from "./transport.js";

describe("createGuardedLookup (DNS rebinding defense)", () => {
  const lookupWith = (addresses: Array<{ address: string; family: number }> | Error) => {
    const resolve = (
      _h: string,
      cb: (err: Error | null, a?: Array<{ address: string; family: number }>) => void,
    ) => (addresses instanceof Error ? cb(addresses) : cb(null, addresses));
    return createGuardedLookup((ip) => !ip.startsWith("10.") && ip !== "127.0.0.1", resolve);
  };

  it("refuses a name that resolves to a private address", async () => {
    const lookup = lookupWith([{ address: "10.0.0.5", family: 4 }]);
    const err = await new Promise<NodeJS.ErrnoException | null>((r) =>
      lookup("evil.example", {}, (e) => r(e)),
    );
    expect(err?.code).toBe("EBLOCKED");
  });

  it("refuses a name when ANY of its addresses is private", async () => {
    const lookup = lookupWith([
      { address: "93.184.216.34", family: 4 },
      { address: "127.0.0.1", family: 4 },
    ]);
    const err = await new Promise<NodeJS.ErrnoException | null>((r) =>
      lookup("mixed.example", { all: true }, (e) => r(e)),
    );
    expect(err?.code).toBe("EBLOCKED");
  });

  it("returns the address (single form) or the list (all form) for a public name", async () => {
    const lookup = lookupWith([{ address: "93.184.216.34", family: 4 }]);
    const single = await new Promise<{ address: unknown; family: unknown }>((r) =>
      lookup("ok.example", {}, (_e, address, family) => r({ address, family })),
    );
    expect(single).toEqual({ address: "93.184.216.34", family: 4 });
    const all = await new Promise<unknown>((r) =>
      lookup("ok.example", { all: true }, (_e, address) => r(address)),
    );
    expect(all).toEqual([{ address: "93.184.216.34", family: 4 }]);
  });

  it("passes a resolver failure through unchanged", async () => {
    const boom = Object.assign(new Error("nx"), { code: "ENOTFOUND" });
    const lookup = lookupWith(boom);
    const err = await new Promise<NodeJS.ErrnoException | null>((r) =>
      lookup("nope.example", {}, (e) => r(e)),
    );
    expect(err?.code).toBe("ENOTFOUND");
  });
});

describe("createHttpTransport against a local server", () => {
  let server: TestServer | undefined;
  afterEach(async () => {
    await server?.close();
    server = undefined;
  });
  const transport = createHttpTransport({ addressPolicy: loopbackLiteralOnly });
  const req = (path: string, extra: Partial<Parameters<typeof transport>[0]> = {}) => ({
    url: new URL(`${server!.origin}${path}`),
    method: "GET" as const,
    timeoutMs: 2000,
    maxBytes: 256 * 1024,
    ...extra,
  });

  it("returns status, lowercase headers and the body for a GET, and no body for a HEAD", async () => {
    server = await startTestServer((_rq, res) => {
      res.writeHead(200, { "Content-Type": "text/html", "X-Thing": "1" });
      res.end("<p>hello</p>");
    });
    const get = await transport(req("/"));
    expect(get).toMatchObject({ status: 200, body: "<p>hello</p>", truncated: false });
    expect(get.headers["content-type"]).toBe("text/html");
    expect(get.headers["x-thing"]).toBe("1");
    const head = await transport(req("/", { method: "HEAD" }));
    expect(head.status).toBe(200);
    expect(head.body).toBe("");
  });

  it("does not follow redirects: it returns the 302 and its location", async () => {
    server = await startTestServer((_rq, res) => {
      res.writeHead(302, { Location: "/elsewhere" });
      res.end();
    });
    const r = await transport(req("/"));
    expect(r.status).toBe(302);
    expect(r.headers.location).toBe("/elsewhere");
    expect(server.hits).toHaveLength(1);
  });

  it("cuts the body off at the size cap and says so", async () => {
    server = await startTestServer((_rq, res) => {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("x".repeat(2_000_000));
    });
    const r = await transport(req("/", { maxBytes: 10_000 }));
    expect(r.truncated).toBe(true);
    expect(r.body.length).toBeLessThanOrEqual(10_000);
  });

  it("never sends cookies, credentials or compression, and identifies itself", async () => {
    server = await startTestServer((_rq, res) => res.end("ok"));
    await transport(req("/"));
    const h = server.hits[0]!.headers;
    expect(h.cookie).toBeUndefined();
    expect(h.authorization).toBeUndefined();
    expect(h["proxy-authorization"]).toBeUndefined();
    expect(h["accept-encoding"]).toBe("identity");
    expect(String(h["user-agent"])).toMatch(/EmailPreFlightQA/);
  });

  it("times out a slow server", async () => {
    server = await startTestServer(() => {
      /* never answers */
    });
    await expect(transport(req("/", { timeoutMs: 150 }))).rejects.toMatchObject({
      kind: "timeout",
    });
  });

  it("maps a refused connection to the refused kind", async () => {
    server = await startTestServer((_rq, res) => res.end("ok"));
    const port = server.port;
    await server.close();
    server = undefined;
    await expect(
      transport({
        url: new URL(`http://127.0.0.1:${port}/`),
        method: "GET",
        timeoutMs: 1000,
        maxBytes: 1000,
      }),
    ).rejects.toMatchObject({ kind: "refused" });
  });

  it("refuses a literal address the policy forbids, before connecting", async () => {
    server = await startTestServer((_rq, res) => res.end("ok"));
    const strict = createHttpTransport({});
    await expect(strict(req("/"))).rejects.toMatchObject({ kind: "blocked" });
    expect(server.hits).toHaveLength(0);
  });

  it("TransportError carries its kind", () => {
    expect(new TransportError("tls", "x").kind).toBe("tls");
  });
});
