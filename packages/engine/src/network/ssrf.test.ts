import { describe, expect, it } from "vitest";
import { checkTarget, isForbiddenIp, strictAddressPolicy } from "./ssrf.js";

describe("isForbiddenIp: IPv4", () => {
  it("refuses private, loopback, link-local, metadata, carrier-grade NAT and reserved ranges", () => {
    for (const ip of [
      "0.0.0.0",
      "0.1.2.3",
      "10.0.0.1",
      "10.255.255.255",
      "100.64.0.1",
      "100.100.100.200", // Alibaba metadata
      "127.0.0.1",
      "127.255.255.254",
      "169.254.169.254", // cloud metadata
      "169.254.0.1",
      "172.16.0.1",
      "172.31.255.255",
      "192.0.0.8",
      "192.0.2.1",
      "192.168.0.1",
      "198.18.0.1",
      "198.51.100.1",
      "203.0.113.9",
      "224.0.0.1",
      "239.255.255.255",
      "240.0.0.1",
      "255.255.255.255",
    ]) {
      expect(isForbiddenIp(ip), ip).toBe(true);
    }
  });

  it("allows ordinary public addresses, including the ranges next to private ones", () => {
    for (const ip of [
      "8.8.8.8",
      "93.184.216.34",
      "172.15.255.255",
      "172.32.0.1",
      "100.63.255.255",
      "100.128.0.1",
      "11.0.0.1",
      "169.253.1.1",
      "192.169.0.1",
    ]) {
      expect(isForbiddenIp(ip), ip).toBe(false);
    }
  });
});

describe("isForbiddenIp: IPv6", () => {
  it("refuses loopback, unspecified, unique-local, link-local, multicast and documentation", () => {
    for (const ip of [
      "::1",
      "::",
      "fc00::1",
      "fd12:3456::1",
      "fd00:ec2::254",
      "fe80::1",
      "febf::1",
      "ff02::1",
      "2001:db8::1",
      "[::1]",
    ]) {
      expect(isForbiddenIp(ip), ip).toBe(true);
    }
  });

  it("refuses IPv4 addresses hidden inside IPv6 forms", () => {
    for (const ip of [
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:10.0.0.1",
      "::ffff:a9fe:a9fe",
      "64:ff9b::7f00:1",
      "2002:7f00:1::",
      "::127.0.0.1",
      "0:0:0:0:0:ffff:c0a8:1",
    ]) {
      expect(isForbiddenIp(ip), ip).toBe(true);
    }
  });

  it("allows public IPv6 and public IPv4 inside IPv6 forms", () => {
    for (const ip of [
      "2606:2800:220:1:248:1893:25c8:1946",
      "2001:4860:4860::8888",
      "::ffff:8.8.8.8",
    ]) {
      expect(isForbiddenIp(ip), ip).toBe(false);
    }
  });

  it("refuses anything it cannot parse (fail closed)", () => {
    for (const ip of [
      "",
      "not-an-ip",
      "1.2.3",
      "1.2.3.4.5",
      "999.1.1.1",
      "::g",
      "1:2:3:4:5:6:7:8:9",
    ]) {
      expect(isForbiddenIp(ip), ip).toBe(true);
    }
  });
});

describe("checkTarget", () => {
  const ok = (u: string) => checkTarget(new URL(u));

  it("allows ordinary public http and https URLs on the default and common web ports", () => {
    for (const u of [
      "https://www.example.com/a",
      "http://www.example.com/",
      "https://www.example.com:443/x",
      "http://www.example.com:8080/x",
      "https://www.example.com:8443/x",
    ]) {
      expect(ok(u), u).toEqual({ ok: true });
    }
  });

  it("refuses every scheme except http and https", () => {
    for (const u of [
      "ftp://www.example.com/",
      "file:///etc/passwd",
      "gopher://www.example.com/",
      "data:text/html,x",
      "javascript:alert(1)",
    ]) {
      expect(ok(u).ok, u).toBe(false);
    }
  });

  it("refuses literal private, loopback and metadata hosts in every spelling", () => {
    for (const u of [
      "http://127.0.0.1/",
      "http://localhost/",
      "http://LOCALHOST:80/",
      "http://[::1]/",
      "http://10.0.0.5/",
      "http://169.254.169.254/latest/meta-data/",
      "http://2130706433/", // decimal 127.0.0.1
      "http://0x7f000001/", // hex
      "http://0177.0.0.1/", // octal
      "http://127.1/",
      "http://[::ffff:127.0.0.1]/",
      "http://[::ffff:7f00:1]/",
      "http://metadata.google.internal/",
      "http://intranet.local/",
      "http://app.localhost/",
    ]) {
      expect(ok(u).ok, u).toBe(false);
    }
  });

  it("refuses unusual ports so the checker cannot be used to probe services", () => {
    for (const u of [
      "http://www.example.com:22/",
      "http://www.example.com:25/",
      "http://www.example.com:6379/",
      "https://www.example.com:3306/",
    ]) {
      expect(ok(u).ok, u).toBe(false);
    }
  });

  it("gives a plain reason when it refuses", () => {
    const r = ok("http://10.0.0.5/");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason.length).toBeGreaterThan(10);
  });

  it("lets a test widen the policy explicitly, and only through options", () => {
    const loopback = (ip: string) => ip === "127.0.0.1";
    expect(
      checkTarget(new URL("http://127.0.0.1:34567/"), { policy: loopback, allowedPorts: [34567] }),
    ).toEqual({ ok: true });
    expect(checkTarget(new URL("http://127.0.0.1:34567/"))).toMatchObject({ ok: false });
  });

  it("the strict policy refuses what isForbiddenIp refuses and allows the rest", () => {
    expect(strictAddressPolicy("10.0.0.1", "x")).toBe(false);
    expect(strictAddressPolicy("93.184.216.34", "x")).toBe(true);
  });
});
