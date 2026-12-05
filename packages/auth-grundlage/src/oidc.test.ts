import { describe, expect, it } from "vitest";
import { oidcKennung, oidcKontoKennung } from "./oidc.ts";

describe("Konto beim OIDC-Anbieter", () => {
  it("bildet die Kennung aus Issuer und sub, ohne Schrägstrich am Ende", () => {
    expect(oidcKennung("https://id.example.de/", "42")).toBe('["https://id.example.de","42"]');
    expect(oidcKontoKennung("https://id.example.de")({ profile: { sub: "42" } })).toBe(oidcKennung("https://id.example.de", "42"));
  });

  it("Angriff: dasselbe sub bei einem anderen Anbieter ist ein anderes Konto", () => {
    expect(oidcKennung("https://a.example", "42")).not.toBe(oidcKennung("https://b.example", "42"));
  });

  it("Angriff: ohne sub gibt es keine Kennung, statt eines gemeinsamen Kontos", () => {
    const kennung = oidcKontoKennung("https://id.example.de");
    for (const profile of [{}, { sub: "" }, { sub: 42 }, { sub: null }]) expect(kennung({ profile })).toBe("");
  });
});
