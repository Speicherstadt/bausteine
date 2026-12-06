import { describe, expect, it } from "vitest";
import { createClientIp } from "./client-ip.ts";

const xff = (value?: string) => new Headers(value === undefined ? {} : { "x-forwarded-for": value });

describe("Client IP behind trusted proxies", () => {
  // Caddy in the same Compose network, optionally preceded by a hoster load balancer
  const clientIp = createClientIp({ trustedProxies: ["172.16.0.0/12", "fd00::/8"] });

  it("uses the entry appended by the trusted proxy", () => {
    expect(clientIp(xff("203.0.113.7"), "172.18.0.2")).toBe("203.0.113.7");
    expect(clientIp(xff("2001:DB8:0:0::7"), "fd00::2")).toBe("2001:db8::7");
  });

  it("Angriff: forged header sent directly to the app does not count", () => {
    // Client bypasses the proxy and sends a different address on every request
    expect(clientIp(xff("1.1.1.1"), "198.51.100.9")).toBe("198.51.100.9");
    expect(clientIp(xff("2.2.2.2"), "198.51.100.9")).toBe("198.51.100.9");
  });

  it("Angriff: forged prefix of the chain behind the proxy does not count", () => {
    // Client sends X-Forwarded-For: 1.1.1.1, proxy appends the real address
    expect(clientIp(xff("1.1.1.1, 203.0.113.7"), "172.18.0.2")).toBe("203.0.113.7");
    // Even a trusted address at the start does not help: entries before the client come from the client
    expect(clientIp(xff("172.18.0.99, 203.0.113.7"), "172.18.0.2")).toBe("203.0.113.7");
  });

  it("walks across multiple trusted proxies", () => {
    expect(clientIp(xff("203.0.113.7, 172.20.0.5"), "172.18.0.2")).toBe("203.0.113.7");
    // Headers joins multiple header lines with a comma
    const two = new Headers();
    two.append("x-forwarded-for", "203.0.113.7");
    two.append("x-forwarded-for", "172.20.0.5");
    expect(clientIp(two, "172.18.0.2")).toBe("203.0.113.7");
  });

  it("formats the same address identically so rate limits do not count it twice", () => {
    expect(clientIp(xff(), "::ffff:198.51.100.9")).toBe("198.51.100.9");
    expect(clientIp(xff("2001:0db8::0007"), "172.18.0.2")).toBe("2001:db8::7");
    expect(clientIp(xff("[2001:db8::7]:4711"), "172.18.0.2")).toBe("2001:db8::7");
    expect(clientIp(xff("203.0.113.7:4711"), "172.18.0.2")).toBe("203.0.113.7");
  });

  it("falls back to the last known address when the header is empty or only contains trusted entries", () => {
    expect(clientIp(xff(), "172.18.0.2")).toBe("172.18.0.2");
    expect(clientIp(xff("172.20.0.5"), "172.18.0.2")).toBe("172.20.0.5");
  });

  it("returns null when the address cannot be determined", () => {
    expect(clientIp(xff("203.0.113.7"), undefined)).toBeNull();
    expect(clientIp(xff("203.0.113.7"), "not-an-ip")).toBeNull();
    expect(clientIp(xff("unknown"), "172.18.0.2")).toBeNull();
  });

  it("uses only the direct peer when no trusted proxies are configured", () => {
    expect(createClientIp({ trustedProxies: [] })(xff("1.1.1.1"), "198.51.100.9")).toBe("198.51.100.9");
  });

  it("reads a custom header when configured by the proxy", () => {
    const realIp = createClientIp({ trustedProxies: ["127.0.0.1"], header: "x-real-ip" });
    expect(realIp(new Headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1" }), "127.0.0.1")).toBe("203.0.113.7");
  });

  it("fails on setup when a trusted network is invalid", () => {
    expect(() => createClientIp({ trustedProxies: ["10.0.0.0/40"] })).toThrow(/prefix length/);
  });

  describe("with at most one proxy", () => {
    // Broad default like an app without custom config: all private ranges, but only a single hop
    const oneHop = createClientIp({ trustedProxies: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"], maxProxies: 1 });

    it("Angriff: client on a home LAN prepends a value to the chain before the proxy appends", () => {
      // Nginx Proxy Manager with $proxy_add_x_forwarded_for: "forged, real client address"
      expect(oneHop(xff("9.9.9.9, 192.168.1.20"), "172.18.0.5")).toBe("192.168.1.20");
      expect(clientIp(xff("9.9.9.9, 192.168.1.20"), "172.18.0.5")).toBe("192.168.1.20");
    });

    it("uses the proxy entry whether public or private", () => {
      expect(oneHop(xff("203.0.113.7"), "172.18.0.5")).toBe("203.0.113.7");
      expect(oneHop(xff("192.168.1.20"), "172.18.0.5")).toBe("192.168.1.20");
      expect(oneHop(xff("1.1.1.1"), "198.51.100.9")).toBe("198.51.100.9");
    });

    it("rejects a limit below 1", () => {
      expect(() => createClientIp({ trustedProxies: [], maxProxies: 0 })).toThrow(/at least 1/);
    });
  });
});
