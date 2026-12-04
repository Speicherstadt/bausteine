import { describe, expect, it } from "vitest";
import { erzeugeEinrichtungscode, pruefeEinrichtungscode } from "./einrichtungscode.ts";

describe("Einrichtungscode", () => {
  it("erzeugt drei Blöcke ohne verwechselbare Zeichen", () => {
    const code = erzeugeEinrichtungscode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(erzeugeEinrichtungscode()).not.toBe(code);
  });

  it("gilt auch klein geschrieben, ohne Bindestriche oder mit Leerzeichen", () => {
    const code = "K7QX-M2RD-W9HP";
    expect(pruefeEinrichtungscode(code, code)).toBe(true);
    expect(pruefeEinrichtungscode("k7qxm2rdw9hp", code)).toBe(true);
    expect(pruefeEinrichtungscode(" K7QX M2RD W9HP ", code)).toBe(true);
  });

  it("Angriff: falscher, leerer oder fehlender Code", () => {
    const code = "K7QX-M2RD-W9HP";
    expect(pruefeEinrichtungscode("K7QX-M2RD-W9HQ", code)).toBe(false);
    expect(pruefeEinrichtungscode("K7QX-M2RD", code)).toBe(false);
    expect(pruefeEinrichtungscode("", code)).toBe(false);
    expect(pruefeEinrichtungscode(null, code)).toBe(false);
    expect(pruefeEinrichtungscode(undefined, code)).toBe(false);
  });

  it("Angriff: ein leer konfigurierter Code lässt nicht jeden durch", () => {
    expect(pruefeEinrichtungscode("-", "")).toBe(false);
    expect(pruefeEinrichtungscode(" ", " - ")).toBe(false);
  });
});
