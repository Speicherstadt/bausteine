import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/*
 * Code für die Ersteinrichtung. Ohne ihn könnte jeder, der eine frisch gestartete Instanz zuerst erreicht, das erste Konto
 * anlegen und damit die Instanz übernehmen. Die App erzeugt ihn beim Start (oder liest ihn aus ihrer Konfiguration), schreibt
 * ihn ins Server-Log, solange es kein Konto gibt, und verlangt ihn beim Anlegen des ersten Kontos.
 */

/** Ohne Doppeldeutiges wie 0/O und 1/I */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Drei Blöcke zu vier Zeichen, z. B. "K7QX-M2RD-W9HP": 60 Bit, zum Abtippen aus dem Log */
export function erzeugeEinrichtungscode(): string {
  return Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")).join("-");
}

const normalisiere = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();
const digest = (code: string) => createHash("sha256").update(normalisiere(code)).digest();

/** Vergleicht in konstanter Zeit; Groß- und Kleinschreibung, Leerzeichen und Bindestriche zählen nicht */
export function pruefeEinrichtungscode(eingabe: string | null | undefined, erwartet: string): boolean {
  if (!eingabe || !normalisiere(erwartet)) return false;
  return timingSafeEqual(digest(eingabe), digest(erwartet));
}
