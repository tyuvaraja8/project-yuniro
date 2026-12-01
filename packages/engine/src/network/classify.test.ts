import { describe, expect, it } from "vitest";
import { classifyOutcome, type FetchObservation } from "./classify.js";
import { captureLanding } from "./landing.js";

const obs = (extra: Partial<FetchObservation> = {}): FetchObservation => ({
  requestedUrl: "https://www.example.com/a",
  hops: [],
  finalUrl: "https://www.example.com/a",
  resolverHealthy: true,
  ...extra,
});

describe("classifyOutcome: HTTP status", () => {
  it("2xx is ok", () => {
    const r = classifyOutcome(obs({ finalStatus: 200 }));
    expect(r).toMatchObject({
      state: "ok",
      status: 200,
      domainChanged: false,
      httpsDowngrade: false,
      chain: [],
    });
    expect(r.unverifiedReason).toBeUndefined();
  });

  it("404 and 410 and 400 are broken", () => {
    for (const s of [404, 410, 400])
      expect(classifyOutcome(obs({ finalStatus: s })).state, String(s)).toBe("broken");
  });

  it("other 4xx that usually mean 'we blocked the robot' are unverified (bot protection), never broken", () => {
    for (const s of [401, 403, 407, 429, 451, 999, 405, 406]) {
      const r = classifyOutcome(obs({ finalStatus: s }));
      expect(r.state, String(s)).toBe("unverified");
      expect(r.unverifiedReason, String(s)).toBe("bot-protection");
    }
  });

  it("5xx is broken, except a bot challenge or a transient gateway error (502, 503, 504; see review.test.ts)", () => {
    for (const s of [500, 501])
      expect(classifyOutcome(obs({ finalStatus: s })).state, String(s)).toBe("broken");
    const challenge = classifyOutcome(
      obs({ finalStatus: 503, headers: { "cf-mitigated": "challenge" } }),
    );
    expect(challenge).toMatchObject({ state: "unverified", unverifiedReason: "bot-protection" });
  });

  it("recognizes challenge pages by header or by a short body marker", () => {
    expect(
      classifyOutcome(
        obs({
          finalStatus: 403,
          headers: { server: "cloudflare" },
          bodySnippet: "<title>Just a moment...</title>",
        }),
      ).unverifiedReason,
    ).toBe("bot-protection");
    expect(
      classifyOutcome(
        obs({ finalStatus: 503, bodySnippet: "Please complete the CAPTCHA to continue" }),
      ).state,
    ).toBe("unverified");
    expect(
      classifyOutcome(obs({ finalStatus: 500, bodySnippet: "Internal Server Error" })).state,
    ).toBe("broken");
  });
});

describe("classifyOutcome: redirects", () => {
  it("a same-domain redirect that ends ok is plain ok but records the final URL", () => {
    const r = classifyOutcome(
      obs({
        requestedUrl: "http://www.example.com/a",
        hops: ["https://www.example.com/a"],
        finalUrl: "https://www.example.com/a",
        finalStatus: 200,
      }),
    );
    expect(r.state).toBe("ok");
    expect(r.resolvedUrl).toBe("https://www.example.com/a");
    expect(r.chain).toEqual(["https://www.example.com/a"]);
  });

  it("a domain change makes it ok-redirect and sets domainChanged", () => {
    const r = classifyOutcome(
      obs({
        hops: ["https://a.example.net/1", "https://www.example.net/final"],
        finalUrl: "https://www.example.net/final",
        finalStatus: 200,
      }),
    );
    expect(r).toMatchObject({
      state: "ok-redirect",
      domainChanged: true,
      httpsDowngrade: false,
      resolvedUrl: "https://www.example.net/final",
    });
    expect(r.chain).toHaveLength(2);
  });

  it("an https to http hop is a downgrade", () => {
    const r = classifyOutcome(
      obs({
        hops: ["http://www.example.com/final"],
        finalUrl: "http://www.example.com/final",
        finalStatus: 200,
      }),
    );
    expect(r).toMatchObject({ state: "ok-redirect", httpsDowngrade: true, domainChanged: false });
  });

  it("an http to https upgrade is not a downgrade", () => {
    const r = classifyOutcome(
      obs({
        requestedUrl: "http://www.example.com/a",
        hops: ["https://www.example.com/a"],
        finalUrl: "https://www.example.com/a",
        finalStatus: 200,
      }),
    );
    expect(r.httpsDowngrade).toBe(false);
  });

  it("a chain over five hops is ok-redirect so the chain itself is reported", () => {
    const hops = ["1", "2", "3", "4", "5", "6"].map((n) => `https://www.example.com/${n}`);
    const r = classifyOutcome(obs({ hops, finalUrl: hops[5] as string, finalStatus: 200 }));
    expect(r.state).toBe("ok-redirect");
    expect(r.chain).toHaveLength(6);
  });

  it("running out of redirects (a loop) is ok-redirect, never broken", () => {
    const hops = ["1", "2", "3", "4", "5", "6"].map((n) => `https://www.example.com/${n}`);
    const r = classifyOutcome(
      obs({ hops, finalUrl: hops[5] as string, error: { kind: "too-many-redirects" } }),
    );
    expect(r.state).toBe("ok-redirect");
    expect(r.status).toBeUndefined();
  });

  it("a redirect to a broken page is broken, and still records the chain", () => {
    const r = classifyOutcome(
      obs({
        hops: ["https://www.example.com/gone"],
        finalUrl: "https://www.example.com/gone",
        finalStatus: 404,
      }),
    );
    expect(r).toMatchObject({ state: "broken", status: 404 });
    expect(r.chain).toEqual(["https://www.example.com/gone"]);
  });
});

describe("classifyOutcome: network failures are unverified, never broken", () => {
  it("timeouts, resets, refusals and TLS problems are unverified", () => {
    const expected: Array<[FetchObservation["error"], string]> = [
      [{ kind: "timeout" }, "timeout"],
      [{ kind: "reset" }, "no-connection"],
      [{ kind: "refused" }, "no-connection"],
      [{ kind: "tls" }, "no-connection"],
      [{ kind: "dns-other" }, "no-connection"],
      [{ kind: "other" }, "no-connection"],
      [{ kind: "blocked" }, "blocked"],
    ];
    for (const [error, reason] of expected) {
      const r = classifyOutcome(obs({ error }));
      expect(r.state, error?.kind).toBe("unverified");
      expect(r.unverifiedReason, error?.kind).toBe(reason);
    }
  });

  it("a name that does not exist is broken only when the resolver is proven healthy", () => {
    expect(
      classifyOutcome(obs({ error: { kind: "dns-notfound" }, resolverHealthy: true })).state,
    ).toBe("broken");
    const offline = classifyOutcome(
      obs({ error: { kind: "dns-notfound" }, resolverHealthy: false }),
    );
    expect(offline).toMatchObject({ state: "unverified", unverifiedReason: "no-connection" });
  });
});

describe("captureLanding and soft 404", () => {
  const words = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");

  it("captures title, first h1 and a 500 character excerpt of visible text", () => {
    const html = `<html><head><title> Spring Sale </title><style>p{color:red}</style></head><body><script>var a=1</script><h1>Big   Sale</h1><h1>Second</h1><p>${words(200)}</p></body></html>`;
    const l = captureLanding(html)!;
    expect(l.title).toBe("Spring Sale");
    expect(l.h1).toBe("Big Sale");
    expect(l.excerpt!.length).toBeLessThanOrEqual(500);
    expect(l.excerpt).toContain("word0");
    expect(l.excerpt).not.toContain("color:red");
    expect(l.excerpt).not.toContain("var a");
    expect(l.soft404).toBe(false);
  });

  it("flags soft 404s by title or heading wording", () => {
    for (const t of [
      "Page not found",
      "404",
      "Page unavailable",
      "This item is no longer available",
      "NOT FOUND",
    ]) {
      expect(
        captureLanding(`<title>${t}</title><body><p>${words(60)}</p></body>`)!.soft404,
        t,
      ).toBe(true);
    }
    expect(captureLanding(`<body><h1>404 Not Found</h1><p>${words(60)}</p></body>`)!.soft404).toBe(
      true,
    );
  });

  it("flags a 200 page with fewer than 20 visible words", () => {
    expect(captureLanding(`<title>Welcome</title><body><p>${words(5)}</p></body>`)!.soft404).toBe(
      true,
    );
    expect(captureLanding(`<title>Welcome</title><body><p>${words(25)}</p></body>`)!.soft404).toBe(
      false,
    );
  });

  it("does not flag normal pages that merely mention 404 in the text", () => {
    expect(
      captureLanding(
        `<title>Error codes explained</title><body><p>${words(40)} 404 means missing</p></body>`,
      )!.soft404,
    ).toBe(false);
  });

  it("copes with empty or broken html", () => {
    expect(captureLanding("")).toMatchObject({ soft404: true });
    expect(captureLanding("<<<>>><title")).toBeDefined();
  });

  it("classifyOutcome carries the landing capture onto an ok result", () => {
    const landing = captureLanding(`<title>Hi</title><body><p>${words(40)}</p></body>`)!;
    expect(classifyOutcome(obs({ finalStatus: 200, landing })).landing).toEqual(landing);
  });
});
