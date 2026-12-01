import { describe, expect, it } from "vitest";
import { classifyOutcome } from "./classify.js";
import { fetchLink, type FetchDeps } from "./fetch.js";
import { html } from "./test-server.js";
import {
  TransportError,
  type Transport,
  type TransportRequest,
  type TransportResponse,
} from "./transport.js";

type Script = Array<
  | TransportResponse
  | TransportError
  | ((req: TransportRequest) => TransportResponse | TransportError)
>;

const resp = (status: number, extra: Partial<TransportResponse> = {}): TransportResponse => ({
  status,
  headers: {},
  body: "",
  truncated: false,
  ...extra,
});
const redirect = (location: string, status = 301) => resp(status, { headers: { location } });

/** A transport that answers from a per-key script and records every call. */
function scripted(map: Record<string, Script>) {
  const calls: string[] = [];
  const requests: TransportRequest[] = [];
  const cursor = new Map<string, number>();
  const transport: Transport = async (req) => {
    const key = `${req.method} ${req.url.href}`;
    calls.push(key);
    requests.push(req);
    const script = map[key];
    if (!script) throw new TransportError("other", `no script for ${key}`);
    const i = cursor.get(key) ?? 0;
    cursor.set(key, i + 1);
    const step = script[Math.min(i, script.length - 1)] as Script[number];
    const out = typeof step === "function" ? step(req) : step;
    if (out instanceof TransportError) throw out;
    return out;
  };
  return { transport, calls, requests };
}

const deps = (transport: Transport, extra: Partial<FetchDeps> = {}): FetchDeps => ({
  transport,
  timeoutMs: 4000,
  maxBytes: 256 * 1024,
  redirectLimit: 5,
  ...extra,
});
const A = "https://www.example.com/a";

describe("fetchLink: methods", () => {
  it("HEAD first, then one GET of the final page to capture the landing page", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [resp(200, { headers: { "content-type": "text/html" } })],
      [`GET ${A}`]: [resp(200, { headers: { "content-type": "text/html" }, body: html("Sale") })],
    });
    const { observation, networkEvidence } = await fetchLink(A, deps(s.transport));
    expect(s.calls).toEqual([`HEAD ${A}`, `GET ${A}`]);
    expect(observation.finalStatus).toBe(200);
    expect(observation.landing).toMatchObject({ title: "Sale", soft404: false });
    expect(networkEvidence).toBe(true);
  });

  it("does not download a non-html resource: the HEAD answer is enough", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [resp(200, { headers: { "content-type": "application/pdf" } })],
    });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(s.calls).toEqual([`HEAD ${A}`]);
    expect(observation.landing).toBeUndefined();
    expect(observation.finalStatus).toBe(200);
  });

  it("falls back to GET when HEAD is rejected", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [resp(405)],
      [`GET ${A}`]: [resp(200, { headers: { "content-type": "text/html" }, body: html("Ok") })],
    });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(s.calls).toEqual([`HEAD ${A}`, `GET ${A}`]);
    expect(observation.finalStatus).toBe(200);
  });

  it("confirms a HEAD 404 with a GET before calling it broken", async () => {
    const s = scripted({ [`HEAD ${A}`]: [resp(404)], [`GET ${A}`]: [resp(404)] });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(s.calls).toEqual([`HEAD ${A}`, `GET ${A}`]);
    expect(classifyOutcome({ ...observation, resolverHealthy: true }).state).toBe("broken");
  });

  it("passes the size cap and timeout to the transport and sends no credentials", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [resp(200, { headers: { "content-type": "text/html" } })],
      [`GET ${A}`]: [resp(200, { body: html("x") })],
    });
    await fetchLink(A, deps(s.transport, { maxBytes: 1234, timeoutMs: 777 }));
    expect(s.requests.every((r) => r.timeoutMs === 777)).toBe(true);
    expect(s.requests.find((r) => r.method === "GET")!.maxBytes).toBe(1234);
  });

  it("strips credentials from the url before requesting it", async () => {
    const withUser = "https://user:secret@www.example.com/a";
    const s = scripted({
      [`HEAD ${A}`]: [resp(200, { headers: { "content-type": "application/pdf" } })],
    });
    await fetchLink(withUser, deps(s.transport));
    expect(s.requests[0]!.url.username).toBe("");
    expect(s.requests[0]!.url.password).toBe("");
  });
});

describe("fetchLink: redirects", () => {
  it("follows a chain, resolving relative locations, and records each destination", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [redirect("/b")],
      "HEAD https://www.example.com/b": [redirect("https://www.example.net/c", 302)],
      "HEAD https://www.example.net/c": [
        resp(200, { headers: { "content-type": "application/pdf" } }),
      ],
    });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(observation.hops).toEqual(["https://www.example.com/b", "https://www.example.net/c"]);
    expect(observation.finalUrl).toBe("https://www.example.net/c");
    expect(observation.finalStatus).toBe(200);
    const r = classifyOutcome({ ...observation, resolverHealthy: true });
    expect(r).toMatchObject({ state: "ok-redirect", domainChanged: true });
  });

  it("stops on a redirect loop", async () => {
    const B = "https://www.example.com/b";
    const s = scripted({ [`HEAD ${A}`]: [redirect(B)], [`HEAD ${B}`]: [redirect(A)] });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(observation.error).toEqual({ kind: "too-many-redirects" });
    expect(classifyOutcome({ ...observation, resolverHealthy: true }).state).toBe("ok-redirect");
  });

  it("stops after the redirect limit (six hops are followed, the seventh is not)", async () => {
    const map: Record<string, Script> = {};
    let prev = A;
    for (let i = 1; i <= 8; i++) {
      const next = `https://www.example.com/r${i}`;
      map[`HEAD ${prev}`] = [redirect(next)];
      prev = next;
    }
    const s = scripted(map);
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(observation.error).toEqual({ kind: "too-many-redirects" });
    expect(observation.hops).toHaveLength(6);
  });

  it("ends a chain of exactly the limit and reports it long only beyond five", async () => {
    const hops = ["r1", "r2", "r3", "r4", "r5", "r6"].map((n) => `https://www.example.com/${n}`);
    const map: Record<string, Script> = { [`HEAD ${A}`]: [redirect(hops[0] as string)] };
    hops.forEach((h, i) => {
      map[`HEAD ${h}`] =
        i < 5
          ? [redirect(hops[i + 1] as string)]
          : [resp(200, { headers: { "content-type": "application/pdf" } })];
    });
    const { observation } = await fetchLink(A, deps(scripted(map).transport));
    expect(observation.hops).toHaveLength(6);
    expect(classifyOutcome({ ...observation, resolverHealthy: true }).state).toBe("ok-redirect");
  });

  it("refuses a redirect to a private address and never requests it", async () => {
    const s = scripted({ [`HEAD ${A}`]: [redirect("http://169.254.169.254/latest/meta-data/")] });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(observation.error).toEqual({ kind: "blocked" });
    expect(s.calls).toEqual([`HEAD ${A}`]);
    expect(observation.hops).toEqual([]);
  });

  it("refuses a redirect to another scheme or to localhost", async () => {
    for (const target of [
      "file:///etc/passwd",
      "ftp://www.example.com/x",
      "http://localhost/admin",
      "http://[::1]/",
      "http://2130706433/",
    ]) {
      const s = scripted({ [`HEAD ${A}`]: [redirect(target)] });
      const { observation } = await fetchLink(A, deps(s.transport));
      expect(observation.error, target).toEqual({ kind: "blocked" });
      expect(s.calls, target).toEqual([`HEAD ${A}`]);
    }
  });

  it("ignores a redirect with no location and treats the response as final", async () => {
    const s = scripted({ [`HEAD ${A}`]: [resp(302)], [`GET ${A}`]: [resp(302)] });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(observation.finalStatus).toBe(302);
    expect(observation.hops).toEqual([]);
  });
});

describe("fetchLink: refusals before any request", () => {
  it("refuses a private, loopback or odd-port starting url without calling the transport", async () => {
    for (const u of [
      "http://10.0.0.1/",
      "http://127.0.0.1/",
      "http://localhost/",
      "ftp://www.example.com/",
      "http://www.example.com:22/",
      "not a url",
    ]) {
      const s = scripted({});
      const { observation, networkEvidence } = await fetchLink(u, deps(s.transport));
      expect(observation.error, u).toEqual({ kind: "blocked" });
      expect(s.calls, u).toEqual([]);
      expect(networkEvidence, u).toBe(false);
    }
  });

  it("a test policy can allow the loopback literal, nothing else", async () => {
    const policy = (ip: string) => ip === "127.0.0.1";
    const url = "http://127.0.0.1:4000/x";
    const s = scripted({
      [`HEAD ${url}`]: [resp(200, { headers: { "content-type": "application/pdf" } })],
    });
    const { observation } = await fetchLink(
      url,
      deps(s.transport, { policy, allowedPorts: [4000] }),
    );
    expect(observation.finalStatus).toBe(200);
  });
});

describe("fetchLink: failures and retries", () => {
  it("retries a timeout once, then succeeds", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [
        new TransportError("timeout", "slow"),
        resp(200, { headers: { "content-type": "application/pdf" } }),
      ],
    });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(s.calls).toEqual([`HEAD ${A}`, `HEAD ${A}`]);
    expect(observation.finalStatus).toBe(200);
  });

  it("gives up after one retry and reports the timeout", async () => {
    const s = scripted({ [`HEAD ${A}`]: [new TransportError("timeout", "slow")] });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(s.calls).toHaveLength(2);
    expect(observation.error).toEqual({ kind: "timeout" });
  });

  it("does not retry a refused-by-policy, tls or name-not-found failure", async () => {
    for (const kind of ["tls", "dns-notfound", "blocked"] as const) {
      const s = scripted({ [`HEAD ${A}`]: [new TransportError(kind, kind)] });
      const { observation } = await fetchLink(A, deps(s.transport));
      expect(s.calls, kind).toHaveLength(1);
      expect(observation.error, kind).toEqual({ kind });
    }
  });

  it("retries a 5xx once on the confirming GET", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [resp(500)],
      [`GET ${A}`]: [
        resp(500),
        resp(200, { headers: { "content-type": "text/html" }, body: html("Back") }),
      ],
    });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(observation.finalStatus).toBe(200);
    expect(s.calls).toEqual([`HEAD ${A}`, `GET ${A}`, `GET ${A}`]);
  });

  it("reports a persistent 5xx as the final status (the classifier calls a plain 500 broken)", async () => {
    const s = scripted({ [`HEAD ${A}`]: [resp(500)], [`GET ${A}`]: [resp(500)] });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(observation.finalStatus).toBe(500);
    expect(classifyOutcome({ ...observation, resolverHealthy: true }).state).toBe("broken");
  });

  it("counts a connection that was refused or reset as evidence the network works, a missing name as none", async () => {
    for (const [kind, evidence] of [
      ["refused", true],
      ["reset", true],
      ["tls", true],
      ["dns-notfound", false],
      ["dns-other", false],
      ["timeout", false],
    ] as const) {
      const s = scripted({ [`HEAD ${A}`]: [new TransportError(kind, kind)] });
      expect((await fetchLink(A, deps(s.transport))).networkEvidence, kind).toBe(evidence);
    }
  });

  it("passes challenge headers and a body snippet through for bot-protection detection", async () => {
    const s = scripted({
      [`HEAD ${A}`]: [resp(403, { headers: { "cf-mitigated": "challenge" } })],
      [`GET ${A}`]: [
        resp(403, {
          headers: { "cf-mitigated": "challenge" },
          body: "<title>Just a moment...</title>",
        }),
      ],
    });
    const { observation } = await fetchLink(A, deps(s.transport));
    expect(classifyOutcome({ ...observation, resolverHealthy: true })).toMatchObject({
      state: "unverified",
      unverifiedReason: "bot-protection",
    });
  });

  it("stops at once when the caller aborts", async () => {
    const ctl = new AbortController();
    ctl.abort();
    const s = scripted({ [`HEAD ${A}`]: [resp(200)] });
    const { observation } = await fetchLink(A, deps(s.transport, { signal: ctl.signal }));
    expect(s.calls).toEqual([]);
    expect(observation.error).toEqual({ kind: "timeout" });
  });
});
