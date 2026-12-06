import { describe, expect, it } from "vitest";
import { formatIp, inNetwork, parseIp, parseNetwork, rateLimitKey } from "./ip.ts";

const canonical = (text: string) => {
  const ip = parseIp(text);
  return ip ? formatIp(ip) : null;
};

describe("IP addresses", () => {
  it("parses IPv4 only in dotted-decimal form with four octets", () => {
    expect(canonical("192.168.0.1")).toBe("192.168.0.1");
    expect(canonical(" 10.0.0.1 ")).toBe("10.0.0.1");
    for (const invalid of ["127.1", "256.0.0.1", "010.0.0.1", "0x7f.0.0.1", "1.2.3.4.5", "1.2.3.", "", "localhost"]) {
      expect(parseIp(invalid), invalid).toBeNull();
    }
  });

  it("formats every IPv6 address canonically (RFC 5952)", () => {
    expect(canonical("2001:0DB8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
    expect(canonical("2001:db8:0:0:1:0:0:1")).toBe("2001:db8::1:0:0:1");
    expect(canonical("2001:db8:0:1:1:1:1:1")).toBe("2001:db8:0:1:1:1:1:1");
    expect(canonical("0:0:0:0:0:0:0:1")).toBe("::1");
    expect(canonical("::")).toBe("::");
    expect(canonical("fe80::1%eth0")).toBe("fe80::1");
    expect(canonical("[2001:db8::1]")).toBe("2001:db8::1");
    // Dotted-decimal form is only valid in the last 32 bits (RFC 4291, Section 2.2, item 3)
    for (const invalid of ["1.2.3.4::", "1.2.3.4::5", "1:2:3:4:5:1.2.3.4::", "::1.2.3.4:5"]) expect(parseIp(invalid), invalid).toBeNull();
    expect(canonical("::1.2.3.4")).toBe("::102:304");
    expect(canonical("1:2:3:4:5:6:1.2.3.4")).toBe("1:2:3:4:5:6:102:304");
    for (const invalid of ["1::2::3", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "12345::", "g::1", "1:2:3:4:5:6:7::8"]) {
      expect(parseIp(invalid), invalid).toBeNull();
    }
  });

  it("treats IPv4-mapped IPv6 as IPv4 so one client cannot have two representations", () => {
    expect(canonical("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(canonical("::ffff:a00:1")).toBe("10.0.0.1");
  });

  it("matches addresses against networks", () => {
    const ip = (text: string) => parseIp(text)!;
    expect(inNetwork(ip("10.1.2.3"), parseNetwork("10.0.0.0/8"))).toBe(true);
    expect(inNetwork(ip("11.0.0.1"), parseNetwork("10.0.0.0/8"))).toBe(false);
    expect(inNetwork(ip("127.0.0.1"), parseNetwork("127.0.0.1"))).toBe(true);
    expect(inNetwork(ip("127.0.0.2"), parseNetwork("127.0.0.1"))).toBe(false);
    expect(inNetwork(ip("fd12::1"), parseNetwork("fd00::/8"))).toBe(true);
    expect(inNetwork(ip("2001:db8::1"), parseNetwork("fd00::/8"))).toBe(false);
    expect(inNetwork(ip("::ffff:10.0.0.1"), parseNetwork("10.0.0.0/8"))).toBe(true);
    expect(inNetwork(ip("10.0.0.1"), parseNetwork("::ffff:10.0.0.0/104"))).toBe(true);
    expect(inNetwork(ip("1.2.3.4"), parseNetwork("0.0.0.0/0"))).toBe(true);
    expect(inNetwork(ip("::1"), parseNetwork("0.0.0.0/0"))).toBe(false);
  });

  it("rejects invalid networks instead of silently trusting nothing", () => {
    for (const invalid of ["10.0.0.0/33", "10.0.0.0/-1", "10.0.0.0/", "fd00::/129", "not-a-network", "::ffff:10.0.0.0/90", "10.0.0.0/8/32"]) {
      expect(() => parseNetwork(invalid), invalid).toThrow();
    }
  });

  it("Angriff: new IPv6 address per request within the same /64 counts as one client", () => {
    expect(rateLimitKey("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(rateLimitKey("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(rateLimitKey("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(rateLimitKey("2001:db8:1:2::1", 48)).toBe("2001:db8:1::/48");
    expect(rateLimitKey("203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitKey("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitKey("not-an-ip")).toBeNull();
    expect(() => rateLimitKey("::1", 129)).toThrow(/prefix length/);
  });
});
