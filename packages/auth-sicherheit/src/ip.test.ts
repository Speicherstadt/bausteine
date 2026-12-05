import { describe, expect, it } from "vitest";
import { imNetz, liesIp, liesNetz, rateLimitSchluessel, schreibeIp } from "./ip.ts";

const normal = (text: string) => {
  const ip = liesIp(text);
  return ip ? schreibeIp(ip) : null;
};

describe("IP-Adressen", () => {
  it("liest IPv4 nur in Punktschreibweise mit vier Dezimalzahlen", () => {
    expect(normal("192.168.0.1")).toBe("192.168.0.1");
    expect(normal(" 10.0.0.1 ")).toBe("10.0.0.1");
    for (const falsch of ["127.1", "256.0.0.1", "010.0.0.1", "0x7f.0.0.1", "1.2.3.4.5", "1.2.3.", "", "localhost"]) {
      expect(liesIp(falsch), falsch).toBeNull();
    }
  });

  it("schreibt jede IPv6-Adresse auf eine Art (RFC 5952)", () => {
    expect(normal("2001:0DB8:0000:0000:0000:0000:0000:0001")).toBe("2001:db8::1");
    expect(normal("2001:db8:0:0:1:0:0:1")).toBe("2001:db8::1:0:0:1");
    expect(normal("2001:db8:0:1:1:1:1:1")).toBe("2001:db8:0:1:1:1:1:1");
    expect(normal("0:0:0:0:0:0:0:1")).toBe("::1");
    expect(normal("::")).toBe("::");
    expect(normal("fe80::1%eth0")).toBe("fe80::1");
    expect(normal("[2001:db8::1]")).toBe("2001:db8::1");
    // Punktschreibweise nur in den letzten 32 Bit (RFC 4291, Abschnitt 2.2, Nr. 3)
    for (const falsch of ["1.2.3.4::", "1.2.3.4::5", "1:2:3:4:5:1.2.3.4::", "::1.2.3.4:5"]) expect(liesIp(falsch), falsch).toBeNull();
    expect(normal("::1.2.3.4")).toBe("::102:304");
    expect(normal("1:2:3:4:5:6:1.2.3.4")).toBe("1:2:3:4:5:6:102:304");
    for (const falsch of ["1::2::3", "1:2:3:4:5:6:7", "1:2:3:4:5:6:7:8:9", "12345::", "g::1", "1:2:3:4:5:6:7::8"]) {
      expect(liesIp(falsch), falsch).toBeNull();
    }
  });

  it("nimmt IPv4 in IPv6 als IPv4, damit ein Client nicht zwei Schreibweisen hat", () => {
    expect(normal("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(normal("::ffff:a00:1")).toBe("10.0.0.1");
  });

  it("prüft Adressen gegen Netze", () => {
    const ip = (t: string) => liesIp(t)!;
    expect(imNetz(ip("10.1.2.3"), liesNetz("10.0.0.0/8"))).toBe(true);
    expect(imNetz(ip("11.0.0.1"), liesNetz("10.0.0.0/8"))).toBe(false);
    expect(imNetz(ip("127.0.0.1"), liesNetz("127.0.0.1"))).toBe(true);
    expect(imNetz(ip("127.0.0.2"), liesNetz("127.0.0.1"))).toBe(false);
    expect(imNetz(ip("fd12::1"), liesNetz("fd00::/8"))).toBe(true);
    expect(imNetz(ip("2001:db8::1"), liesNetz("fd00::/8"))).toBe(false);
    expect(imNetz(ip("::ffff:10.0.0.1"), liesNetz("10.0.0.0/8"))).toBe(true);
    expect(imNetz(ip("10.0.0.1"), liesNetz("::ffff:10.0.0.0/104"))).toBe(true);
    expect(imNetz(ip("1.2.3.4"), liesNetz("0.0.0.0/0"))).toBe(true);
    expect(imNetz(ip("::1"), liesNetz("0.0.0.0/0"))).toBe(false);
  });

  it("lehnt ungültige Netze ab, statt still nichts zu vertrauen", () => {
    for (const falsch of ["10.0.0.0/33", "10.0.0.0/-1", "10.0.0.0/", "fd00::/129", "kein-netz", "::ffff:10.0.0.0/90", "10.0.0.0/8/32"]) {
      expect(() => liesNetz(falsch), falsch).toThrow();
    }
  });

  it("Angriff: neue IPv6-Adresse je Anfrage aus demselben /64 zählt als ein Client", () => {
    expect(rateLimitSchluessel("2001:db8:1:2::1")).toBe("2001:db8:1:2::/64");
    expect(rateLimitSchluessel("2001:db8:1:2:ffff:ffff:ffff:ffff")).toBe("2001:db8:1:2::/64");
    expect(rateLimitSchluessel("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64");
    expect(rateLimitSchluessel("2001:db8:1:2::1", 48)).toBe("2001:db8:1::/48");
    expect(rateLimitSchluessel("203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitSchluessel("::ffff:203.0.113.7")).toBe("203.0.113.7");
    expect(rateLimitSchluessel("kein-ip")).toBeNull();
    expect(() => rateLimitSchluessel("::1", 129)).toThrow(/Präfixlänge/);
  });
});
