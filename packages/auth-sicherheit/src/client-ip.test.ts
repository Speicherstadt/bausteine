import { describe, expect, it } from "vitest";
import { erzeugeClientIp } from "./client-ip.ts";

const xff = (wert?: string) => new Headers(wert === undefined ? {} : { "x-forwarded-for": wert });

describe("Client-Adresse hinter vertrauten Proxys", () => {
  // Caddy im selben Compose-Netz, davor optional ein Load Balancer des Hosters
  const clientIp = erzeugeClientIp({ vertrauteProxys: ["172.16.0.0/12", "fd00::/8"] });

  it("nimmt den Eintrag, den der vertraute Proxy angehängt hat", () => {
    expect(clientIp(xff("203.0.113.7"), "172.18.0.2")).toBe("203.0.113.7");
    expect(clientIp(xff("2001:DB8:0:0::7"), "fd00::2")).toBe("2001:db8::7");
  });

  it("Angriff: ein gefälschter Header direkt an die App zählt nicht", () => {
    // Der Client erreicht die App am Proxy vorbei und gibt mit jeder Anfrage eine andere Adresse an
    expect(clientIp(xff("1.1.1.1"), "198.51.100.9")).toBe("198.51.100.9");
    expect(clientIp(xff("2.2.2.2"), "198.51.100.9")).toBe("198.51.100.9");
  });

  it("Angriff: ein gefälschter Anfang der Kette hinter dem Proxy zählt nicht", () => {
    // Der Client schickt X-Forwarded-For: 1.1.1.1 mit, der Proxy hängt die echte Adresse an
    expect(clientIp(xff("1.1.1.1, 203.0.113.7"), "172.18.0.2")).toBe("203.0.113.7");
    // Auch eine vertraute Adresse am Anfang hilft nicht: Davor stehende Einträge stammen vom Client
    expect(clientIp(xff("172.18.0.99, 203.0.113.7"), "172.18.0.2")).toBe("203.0.113.7");
  });

  it("geht über mehrere vertraute Proxys", () => {
    expect(clientIp(xff("203.0.113.7, 172.20.0.5"), "172.18.0.2")).toBe("203.0.113.7");
    // Mehrere Header-Zeilen fügt Headers mit Komma zusammen
    const zwei = new Headers();
    zwei.append("x-forwarded-for", "203.0.113.7");
    zwei.append("x-forwarded-for", "172.20.0.5");
    expect(clientIp(zwei, "172.18.0.2")).toBe("203.0.113.7");
  });

  it("schreibt dieselbe Adresse immer gleich, damit das Rate-Limit sie nicht doppelt zählt", () => {
    expect(clientIp(xff(), "::ffff:198.51.100.9")).toBe("198.51.100.9");
    expect(clientIp(xff("2001:0db8::0007"), "172.18.0.2")).toBe("2001:db8::7");
    expect(clientIp(xff("[2001:db8::7]:4711"), "172.18.0.2")).toBe("2001:db8::7");
    expect(clientIp(xff("203.0.113.7:4711"), "172.18.0.2")).toBe("203.0.113.7");
  });

  it("ohne Header oder nur mit vertrauten Einträgen bleibt die letzte bekannte Adresse", () => {
    expect(clientIp(xff(), "172.18.0.2")).toBe("172.18.0.2");
    expect(clientIp(xff("172.20.0.5"), "172.18.0.2")).toBe("172.20.0.5");
  });

  it("gibt null zurück, wenn die Adresse nicht feststeht", () => {
    expect(clientIp(xff("203.0.113.7"), undefined)).toBeNull();
    expect(clientIp(xff("203.0.113.7"), "kein-ip")).toBeNull();
    expect(clientIp(xff("unbekannt"), "172.18.0.2")).toBeNull();
  });

  it("ohne vertraute Proxys zählt nur die Gegenstelle", () => {
    expect(erzeugeClientIp({ vertrauteProxys: [] })(xff("1.1.1.1"), "198.51.100.9")).toBe("198.51.100.9");
  });

  it("liest einen anderen Header, wenn der Proxy ihn so nennt", () => {
    const realIp = erzeugeClientIp({ vertrauteProxys: ["127.0.0.1"], header: "x-real-ip" });
    expect(realIp(new Headers({ "x-real-ip": "203.0.113.7", "x-forwarded-for": "1.1.1.1" }), "127.0.0.1")).toBe("203.0.113.7");
  });

  it("bricht bei einem ungültigen vertrauten Netz schon beim Einrichten ab", () => {
    expect(() => erzeugeClientIp({ vertrauteProxys: ["10.0.0.0/40"] })).toThrow(/Präfixlänge/);
  });

  describe("mit höchstens einem Proxy", () => {
    // Weit gefasst wie in einer App ohne eigene Angabe: alle privaten Netze, aber nur ein Sprung
    const einSprung = erzeugeClientIp({ vertrauteProxys: ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"], hoechstensProxys: 1 });

    it("Angriff: Client im Heimnetz setzt einen Wert vor die Kette, der Proxy hängt an", () => {
      // Nginx Proxy Manager mit $proxy_add_x_forwarded_for: „gefälscht, echte Adresse des Clients“
      expect(einSprung(xff("9.9.9.9, 192.168.1.20"), "172.18.0.5")).toBe("192.168.1.20");
      expect(clientIp(xff("9.9.9.9, 192.168.1.20"), "172.18.0.5")).toBe("192.168.1.20");
    });

    it("nimmt den Eintrag des Proxys, ob öffentlich oder privat", () => {
      expect(einSprung(xff("203.0.113.7"), "172.18.0.5")).toBe("203.0.113.7");
      expect(einSprung(xff("192.168.1.20"), "172.18.0.5")).toBe("192.168.1.20");
      expect(einSprung(xff("1.1.1.1"), "198.51.100.9")).toBe("198.51.100.9");
    });

    it("lehnt eine Grenze unter 1 ab", () => {
      expect(() => erzeugeClientIp({ vertrauteProxys: [], hoechstensProxys: 0 })).toThrow(/mindestens 1/);
    });
  });
});
