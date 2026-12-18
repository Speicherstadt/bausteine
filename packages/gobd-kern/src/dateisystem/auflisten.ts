import type { Dirent } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import { join } from "node:path";
import type { Speichereintrag } from "../dateispeicher.ts";
import { KENNUNG, kennung } from "../schema.ts";
import { type Ablage, REST } from "./ablage.ts";

const HASH = /^[0-9a-f]{64}$/;
const ORDNER = /^[0-9a-f]{2}$/;
/** Ordner und Dateien unter enc/<id>/: Teile ohne `.`, Reste mit der Endung aus `speichern` */
const TEIL = /^[A-Za-z0-9_-]+$/;
const TEIL_REST = /^[A-Za-z0-9_-]+\.[0-9a-f]{12}\.tmp$/;

/**
 * Die Dateien und Reste des eigenen Schemas. Unverschlüsselt die Ordner mit zwei Hex-Zeichen und darin nur Namen, die
 * zum Ordner passen; verschlüsselt alles unter enc/<id>/ des eigenen Schlüssels. Verknüpfungen folgt sie nicht, auch
 * nicht an enc oder enc/<id> selbst, damit keine Datei außerhalb in die Liste kommt (und von dort ins Entfernen).
 */
export async function* auflisten(a: Ablage): AsyncGenerator<Speichereintrag> {
  const wurzel = a.wurzel();
  if (!a.verschluesselung) {
    yield* klareEintraege(wurzel);
    return;
  }
  const id = kennung(a.verschluesselung);
  if ((await echterOrdner(join(wurzel, "enc"))) && (await echterOrdner(join(wurzel, "enc", id)))) yield* darunter(wurzel, ["enc", id]);
}

async function* klareEintraege(wurzel: string): AsyncGenerator<Speichereintrag> {
  for await (const ordner of eintraege(wurzel)) {
    if (!ordner.isDirectory() || !ORDNER.test(ordner.name)) continue;
    for await (const datei of eintraege(join(wurzel, ordner.name))) {
      if (!datei.name.startsWith(ordner.name)) continue;
      const art = HASH.test(datei.name) ? "datei" : REST.test(datei.name) ? "rest" : null;
      if (!art) continue;
      const info = await lstat(join(wurzel, ordner.name, datei.name)).catch(ohneFehlend);
      if (!info?.isFile()) continue;
      const angaben = { groesse: info.size, geaendert: info.mtime };
      yield art === "datei" ? { art, sha256: datei.name, ...angaben } : { art, name: datei.name, ...angaben };
    }
  }
}

async function* darunter(wurzel: string, teile: string[]): AsyncGenerator<Speichereintrag> {
  const ordner = join(wurzel, ...teile);
  for await (const eintrag of eintraege(ordner)) {
    const name = [...teile, eintrag.name];
    if (eintrag.isDirectory()) {
      if (TEIL.test(eintrag.name)) yield* darunter(wurzel, name);
      continue;
    }
    const art = TEIL.test(eintrag.name) ? "verschluesselt" : TEIL_REST.test(eintrag.name) ? "rest" : null;
    if (!art) continue;
    const info = await lstat(join(ordner, eintrag.name)).catch(ohneFehlend);
    if (info?.isFile()) yield { art, name: name.join("/"), groesse: info.size, geaendert: info.mtime };
  }
}

/** Ob unverschlüsselte Dateien liegen und unter welchen Schlüsseln verschlüsselte; je Teil bis zum ersten Eintrag */
export async function inhalt(a: Ablage): Promise<{ unverschluesselt: boolean; verschluesselt: string[] }> {
  const wurzel = a.wurzel();
  const verschluesselt: string[] = [];
  if (await echterOrdner(join(wurzel, "enc"))) {
    for await (const ordner of eintraege(join(wurzel, "enc"))) {
      if (ordner.isDirectory() && KENNUNG.test(ordner.name) && (await etwas(darunter(wurzel, ["enc", ordner.name])))) verschluesselt.push(ordner.name);
    }
  }
  return { unverschluesselt: await etwas(klareEintraege(wurzel)), verschluesselt: verschluesselt.sort() };
}

/** Ob eine Liste etwas enthält; liest nur bis zum ersten Eintrag */
async function etwas(liste: AsyncGenerator<Speichereintrag>): Promise<boolean> {
  for await (const _ of liste) return true;
  return false;
}

async function echterOrdner(pfad: string): Promise<boolean> {
  return (await lstat(pfad).catch(ohneFehlend))?.isDirectory() ?? false;
}

/** Einträge eines Ordners, einzeln gelesen; ein Ordner, den es (nicht mehr) gibt, ist leer */
async function* eintraege(ordner: string): AsyncGenerator<Dirent> {
  const offen = await opendir(ordner).catch(ohneFehlend);
  if (offen) yield* offen;
}

function ohneFehlend(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
}
