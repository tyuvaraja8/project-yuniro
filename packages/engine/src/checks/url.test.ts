import { describe, expect, it } from "vitest";
import {
  editDistance,
  isApexHost,
  isIpv4,
  isPrivateOrInternalHost,
  parseHttpUrl,
  registrableDomain,
} from "./url.js";

describe("parseHttpUrl", () => {
  it("splits scheme, userinfo, host, port, path, query and hash with offsets", () => {
    const u = parseHttpUrl("https://user:pw@www.example.com:8080/a/b?x=1&y=2#frag")!;
    expect(u).toMatchObject({
      scheme: "https",
      userinfo: "user:pw",
      host: "www.example.com",
      port: "8080",
      path: "/a/b",
      query: "x=1&y=2",
      hash: "frag",
    });
    expect(
      "https://user:pw@www.example.com:8080/a/b?x=1&y=2#frag".slice(
        u.hostStart,
        u.hostStart + u.host.length,
      ),
    ).toBe("www.example.com");
  });

  it("lowercases scheme and host, keeps the original offsets", () => {
    const s = "HTTPS://WWW.Example.COM/Path";
    const u = parseHttpUrl(s)!;
    expect(u.scheme).toBe("https");
    expect(u.host).toBe("www.example.com");
    expect(s.slice(u.hostStart, u.hostStart + u.host.length).toLowerCase()).toBe("www.example.com");
  });

  it("handles bracketed IPv6 hosts and missing paths", () => {
    expect(parseHttpUrl("http://[::1]:3000/x")!.host).toBe("[::1]");
    const bare = parseHttpUrl("https://example.com")!;
    expect(bare.path).toBe("");
    expect(bare.query).toBeNull();
  });

  it("returns null for other schemes and non-URLs", () => {
    for (const s of [
      "mailto:a@b.com",
      "tel:+15555550100",
      "javascript:void(0)",
      "ftp://x.com",
      "/relative",
      "TBD",
      "",
    ]) {
      expect(parseHttpUrl(s), s).toBeNull();
    }
  });

  it("finds the query start and hash start offsets", () => {
    const s = "https://www.example.com/p?a=1#top";
    const u = parseHttpUrl(s)!;
    expect(s.slice(u.queryStart)).toBe("a=1#top");
    expect(s.slice(u.hashStart)).toBe("top");
  });
});

describe("domains", () => {
  it("finds the registrable domain, including two-level suffixes", () => {
    expect(registrableDomain("www.example.com")).toBe("example.com");
    expect(registrableDomain("shop.mail.example.com")).toBe("example.com");
    expect(registrableDomain("www.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("example.com")).toBe("example.com");
    expect(registrableDomain("localhost")).toBe("localhost");
  });

  it("calls only hosts with no subdomain apex", () => {
    expect(isApexHost("example.com")).toBe(true);
    expect(isApexHost("example.co.uk")).toBe(true);
    expect(isApexHost("www.example.com")).toBe(false);
    expect(isApexHost("shop.example.com")).toBe(false);
    expect(isApexHost("localhost")).toBe(false);
    expect(isApexHost("192.168.1.10")).toBe(false);
    expect(isApexHost("[::1]")).toBe(false);
  });

  it("recognizes ipv4 and private, loopback, link-local and internal hosts", () => {
    expect(isIpv4("192.168.1.10")).toBe(true);
    expect(isIpv4("999.1.1.1")).toBe(false);
    for (const h of [
      "localhost",
      "127.0.0.1",
      "10.0.0.5",
      "172.16.4.4",
      "172.31.255.1",
      "192.168.0.1",
      "169.254.169.254",
      "[::1]",
      "0.0.0.0",
      "intranet.local",
      "app.internal",
      "x.localhost",
    ]) {
      expect(isPrivateOrInternalHost(h), h).toBe(true);
    }
    for (const h of ["8.8.8.8", "172.32.0.1", "www.example.com", "172.15.0.1"]) {
      expect(isPrivateOrInternalHost(h), h).toBe(false);
    }
  });

  it("computes edit distance", () => {
    expect(editDistance("example.com", "examp1e.com")).toBe(1);
    expect(editDistance("example.com", "example.com")).toBe(0);
    expect(editDistance("abc", "")).toBe(3);
    expect(editDistance("kitten", "sitting")).toBe(3);
  });
});
