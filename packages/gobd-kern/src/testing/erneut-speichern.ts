import { readFile, stat, utimes } from "node:fs/promises";
import { expect } from "vitest";
import type { AuflistbarerDateispeicher, Speichereintrag } from "../dateispeicher.ts";

const DAMALS = new Date("2026-03-01T08:00:00Z");
/** Spielraum für grobe Zeitstempel (FAT etwa auf 2 s) */
const SPIELRAUM_MS = 2000;

/** Die beiden Wege, eine schon liegende Datei erneut zu speichern */
export const wege = [
  { weg: "speichern", erneut: (speicher: AuflistbarerDateispeicher, _name: string, bytes: Uint8Array) => speicher.speichern(bytes) },
  {
    weg: "rohSpeichern",
    erneut: async (speicher: AuflistbarerDateispeicher, name: string) => speicher.rohSpeichern(name, await speicher.rohLaden(name)),
  },
];

/**
 * Speichert, setzt die letzte Änderung weit zurück und speichert erneut: `auflisten` und `nachsehen` nennen eine aktuelle
 * Zeit, es liegen dieselben Bytes in derselben Datei (gleiche Inode, mit `bigint` auch unter NTFS genau).
 */
export async function pruefeErneutesSpeichern(speicher: AuflistbarerDateispeicher, bytes: Uint8Array, erneut: (typeof wege)[number]["erneut"]): Promise<void> {
  const hash = await speicher.speichern(bytes);
  const pfad = speicher.pfad(hash);
  await utimes(pfad, DAMALS, DAMALS);
  const vorher = { roh: await readFile(pfad), ino: (await stat(pfad, { bigint: true })).ino };

  const seit = Date.now() - SPIELRAUM_MS;
  expect(await erneut(speicher, speicher.name(hash), bytes)).toBe(hash);

  const liste: Speichereintrag[] = [];
  for await (const eintrag of speicher.auflisten()) liste.push(eintrag);
  expect(liste).toHaveLength(1);
  expect(liste[0]?.geaendert.getTime()).toBeGreaterThanOrEqual(seit);
  expect((await speicher.nachsehen(speicher.name(hash)))?.geaendert.getTime()).toBeGreaterThanOrEqual(seit);
  expect(await readFile(pfad)).toEqual(vorher.roh);
  expect((await stat(pfad, { bigint: true })).ino).toBe(vorher.ino);
}
