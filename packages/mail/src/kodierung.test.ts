import { describe, expect, it } from "vitest";
import { base64Text, kopfwert } from "./kodierung.ts";

const lesen = (wert: string) =>
  wert
    .split("\r\n ")
    .map((w) => Buffer.from(w.slice(10, -2), "base64"))
    .reduce((a, b) => Buffer.concat([a, b]))
    .toString("utf8");

describe("Kopfzeilen und Text", () => {
  it("lässt reines ASCII, wie es ist", () => {
    expect(kopfwert("Rechnung 2026-17")).toBe("Rechnung 2026-17");
  });

  it("kodiert Umlaute nach RFC 2047 und schneidet kein Zeichen durch", () => {
    const text = "Größe ".repeat(20);
    const wert = kopfwert(text);
    for (const wort of wert.split("\r\n ")) {
      expect(wort).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(wort.length).toBeLessThanOrEqual(75);
      expect(Buffer.from(wort.slice(10, -2), "base64").toString("utf8")).not.toContain("�");
    }
    expect(lesen(wert)).toBe(text);
  });

  it("Angriff: ein Zeilenumbruch im Betreff beginnt keine neue Kopfzeile", () => {
    expect(kopfwert("Hallo\r\nBcc: alle@example.de")).toBe("Hallo Bcc: alle@example.de");
  });

  it("kodiert Text, der wie ein kodiertes Wort aussieht", () => {
    expect(lesen(kopfwert("=?UTF-8?B?eA==?="))).toBe("=?UTF-8?B?eA==?=");
  });

  it("Text als Base64 in Zeilen zu 76 Zeichen, ein Punkt allein beendet nichts", () => {
    const text = base64Text(`Erste Zeile\n.\n${"x".repeat(200)}`);
    for (const zeile of text.split("\r\n")) expect(zeile.length).toBeLessThanOrEqual(76);
    expect(text.split("\r\n")).not.toContain(".");
    expect(Buffer.from(text.replace(/\r\n/g, ""), "base64").toString()).toBe(`Erste Zeile\r\n.\r\n${"x".repeat(200)}`);
  });
});
