import { describe, expect, it } from "vitest";
import { erzeugeHerkunftspruefung } from "./herkunft.ts";

// Hinter dem Proxy sieht die App eine interne Adresse; verglichen wird mit der öffentlichen Herkunft
const pruefen = erzeugeHerkunftspruefung({ erlaubt: ["https://haben.example.de/"] });
const anfrage = (method: string, headers: Record<string, string> = {}) => pruefen(new Request("http://app:3000/_serverFn/x", { method, headers }));
const ok = (method: string, headers?: Record<string, string>) => anfrage(method, headers).ok;

describe("Schutz vor Anfragen fremder Seiten", () => {
  it("lässt schreibende Anfragen der eigenen Seite zu", () => {
    expect(ok("POST", { "sec-fetch-site": "same-origin" })).toBe(true);
    expect(ok("POST", { origin: "https://haben.example.de" })).toBe(true);
    expect(ok("DELETE", { referer: "https://haben.example.de/rechnungen/1" })).toBe(true);
  });

  it("Angriff: Formular oder fetch einer fremden Seite", () => {
    expect(anfrage("POST", { "sec-fetch-site": "cross-site" })).toEqual({ ok: false, grund: "Sec-Fetch-Site: cross-site" });
    expect(ok("POST", { origin: "https://boese.example" })).toBe(false);
    expect(ok("PUT", { referer: "https://boese.example/seite" })).toBe(false);
  });

  it("Angriff: Nachbar-Subdomain, die das Cookie mit SameSite=Lax mitschicken kann", () => {
    expect(ok("POST", { "sec-fetch-site": "same-site" })).toBe(false);
    expect(ok("POST", { origin: "https://andere.example.de" })).toBe(false);
  });

  it("Angriff: Sec-Fetch-Site geht vor einem passenden Origin", () => {
    // Setzt der Browser Sec-Fetch-Site, ist es verlässlicher als jeder andere Header
    expect(ok("POST", { "sec-fetch-site": "cross-site", origin: "https://haben.example.de" })).toBe(false);
    expect(ok("POST", { "sec-fetch-site": "none" })).toBe(false);
  });

  it("Angriff: Origin null, falsches Schema oder falscher Port", () => {
    expect(ok("POST", { origin: "null" })).toBe(false);
    expect(ok("POST", { origin: "http://haben.example.de" })).toBe(false);
    expect(ok("POST", { origin: "https://haben.example.de:8443" })).toBe(false);
    expect(ok("POST", { origin: "https://haben.example.de.boese.example" })).toBe(false);
    expect(ok("POST", { referer: "kein url" })).toBe(false);
  });

  it("prüft lesende Anfragen nicht", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "get"]) expect(ok(method, { "sec-fetch-site": "cross-site" })).toBe(true);
  });

  it("ohne jeden Herkunfts-Header entscheidet die Einstellung", () => {
    expect(ok("POST")).toBe(true);
    const streng = erzeugeHerkunftspruefung({ erlaubt: ["https://haben.example.de"], ohneHerkunft: "ablehnen" });
    expect(streng(new Request("http://app:3000/x", { method: "POST" }))).toEqual({ ok: false, grund: "Herkunft unbekannt" });
  });

  it("kennt mehrere eigene Herkünfte", () => {
    const zwei = erzeugeHerkunftspruefung({ erlaubt: ["https://a.example.de", "http://localhost:3000"] });
    expect(zwei(new Request("http://app/x", { method: "POST", headers: { origin: "http://localhost:3000" } })).ok).toBe(true);
  });
});
