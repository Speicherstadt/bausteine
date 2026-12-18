import { pruefenAlleMit } from "../pruefen-alle.ts";
import { auflisten, inhalt, nachsehen, versionierung, zugangPruefen } from "./bucket.ts";
import { laden, loeschen, pruefen, rohLaden, rohSpeichern, speichern } from "./dateien.ts";
import { kontext } from "./kontext.ts";
import type { Objektspeicher, ObjektspeicherOptionen } from "./typen.ts";

export type { S3Fehler, S3Ziel } from "./anfrage.ts";
export { VERSCHLUESSELT } from "../schema.ts";
export type { Zugang } from "./signatur.ts";
export type { Objekteintrag, Objektspeicher, ObjektspeicherOptionen, Verschluesselung } from "./typen.ts";

/**
 * Speicher in einem S3-kompatiblen Bucket, mit denselben Zusagen wie `dateispeicher`: Ein Objekt liegt unter seinem
 * SHA-256 (verschlüsselt unter einem Namen, der ihn nicht verrät), wird nie überschrieben und beim Lesen gegen den Hash
 * geprüft. Anfragen signiert er selbst (`signatur.ts`), ohne weitere Abhängigkeit.
 */
export function objektspeicher(optionen: ObjektspeicherOptionen): Objektspeicher {
  const k = kontext(optionen);
  const pruefenEines = (sha256: string) => pruefen(k, sha256);
  return {
    name: k.name,
    speichern: (bytes) => speichern(k, bytes),
    laden: (sha256) => laden(k, sha256),
    rohLaden: (name) => rohLaden(k, name),
    rohSpeichern: (name, roh) => rohSpeichern(k, name, roh),
    pruefen: pruefenEines,
    pruefenAlle: pruefenAlleMit(pruefenEines),
    entfernen: async (sha256) => loeschen(k, k.name(sha256), `${k.bezeichnung} ${sha256} entfernen`),
    auflisten: () => auflisten(k),
    nachsehen: (name) => nachsehen(k, name),
    objektEntfernen: async (name) => loeschen(k, k.eigenerName(name), `${k.bezeichnung} ${name} entfernen`),
    zugangPruefen: () => zugangPruefen(k),
    versionierung: () => versionierung(k),
    inhalt: () => inhalt(k),
  };
}
