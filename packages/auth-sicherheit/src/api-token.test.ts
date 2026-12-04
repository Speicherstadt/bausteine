import { describe, expect, it } from "vitest";
import { bearerToken, erzeugeApiToken, hashApiToken } from "./api-token.ts";

const bearer = (wert: string) => new Headers({ authorization: wert });

describe("API-Tokens", () => {
  it("erzeugt 256 Bit Zufall hinter dem Präfix und speichert nur den Hash", () => {
    const { token, hash, anzeige } = erzeugeApiToken("hb_");
    expect(token).toMatch(/^hb_[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(hashApiToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(anzeige).toBe(token.slice(0, 7));
    expect(erzeugeApiToken("hb_").token).not.toBe(token);
  });

  it("lehnt Präfixe ab, die Secret-Scanner schlecht finden", () => {
    for (const falsch of ["hb", "HB_", "_", "hb-", "sehrlangespraefix_"]) expect(() => erzeugeApiToken(falsch), falsch).toThrow(/Präfix/);
  });

  it("liest das Token aus dem Bearer-Header", () => {
    const { token } = erzeugeApiToken("hb_");
    expect(bearerToken(bearer(`Bearer ${token}`), ["hb_"])).toBe(token);
    expect(bearerToken(bearer(`bearer  ${token}`), ["hb_", "hba_"])).toBe(token);
    expect(bearerToken(bearer("Bearer hba_abc"), ["hb_", "hba_"])).toBe("hba_abc");
  });

  it("gibt fremde, leere oder verformte Tokens nicht weiter", () => {
    expect(bearerToken(new Headers(), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Bearer belegt_abc"), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Bearer hb_"), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Basic aGI6eA=="), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Bearer hb_abc extra"), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("hb_abc"), ["hb_"])).toBeNull();
  });
});
