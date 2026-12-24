import type { Dirent, Stats } from "node:fs";
import { lstat, opendir } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import type { Speichereintrag } from "../dateispeicher.ts";
import { imSchema, KENNUNG, kennung } from "../schema.ts";
import { type Ablage, REST } from "./ablage.ts";

const HASH = /^[0-9a-f]{64}$/;
const ORDNER = /^[0-9a-f]{2}$/;

/**
 * Die Dateien und Reste des eigenen Schemas: in Ordnern mit zwei Hex-Zeichen nur Namen, die zum Ordner passen und die
 * Form eines Hashes haben, unverschlüsselt unter der Wurzel, verschlüsselt unter enc/<id>/ des eigenen Schlüssels.
 * Verknüpfungen folgt sie nicht, auch nicht an enc oder enc/<id> selbst.
 */
export async function* auflisten(a: Ablage): AsyncGenerator<Speichereintrag> {
  const wurzel = a.wurzel();
  if (!a.verschluesselung) {
    yield* klareEintraege(wurzel);
    return;
  }
  const id = kennung(a.verschluesselung);
  if ((await echterOrdner(join(wurzel, "enc"))) && (await echterOrdner(join(wurzel, "enc", id)))) yield* verschluesselte(wurzel, id);
}

interface Fund {
  ordner: string;
  datei: string;
  art: "hash" | "rest";
  info: Stats;
}

/** Dateien in den Ordnern aus zwei Hex-Zeichen unter `basis`, nur Namen, die zum Ordner passen; Hash oder Rest */
async function* inOrdnern(basis: string): AsyncGenerator<Fund> {
  for await (const ordner of eintraege(basis)) {
    if (!ordner.isDirectory() || !ORDNER.test(ordner.name)) continue;
    for await (const datei of eintraege(join(basis, ordner.name))) {
      if (!datei.name.startsWith(ordner.name)) continue;
      const art = HASH.test(datei.name) ? "hash" : REST.test(datei.name) ? "rest" : null;
      if (!art) continue;
      const info = await lstat(join(basis, ordner.name, datei.name)).catch(ohneFehlend);
      if (info?.isFile()) yield { ordner: ordner.name, datei: datei.name, art, info };
    }
  }
}

async function* klareEintraege(wurzel: string): AsyncGenerator<Speichereintrag> {
  for await (const { datei, art, info } of inOrdnern(wurzel)) {
    const angaben = { groesse: info.size, geaendert: info.mtime };
    yield art === "hash" ? { art: "datei", sha256: datei, ...angaben } : { art: "rest", name: datei, ...angaben };
  }
}

async function* verschluesselte(wurzel: string, id: string): AsyncGenerator<Speichereintrag> {
  for await (const { ordner, datei, art, info } of inOrdnern(join(wurzel, "enc", id))) {
    const name = `enc/${id}/${ordner}/${datei}`;
    yield { art: art === "hash" ? "verschluesselt" : "rest", name, groesse: info.size, geaendert: info.mtime };
  }
}

/**
 * Der Eintrag unter einem Namen aus `name` oder `auflisten`, wie dort, oder `undefined`, wenn dort keine Datei liegt.
 * Ist ein Ordner zwischen Wurzel und Datei eine Verknüpfung, etwa nach dem Auflisten getauscht, liegt dort keine.
 */
export async function nachsehen(a: Ablage, name: string): Promise<Speichereintrag | undefined> {
  const datei = imSchema(name, a.verschluesselung);
  if (!datei && !a.istRest(name)) throw new Error("Ungültiger Name einer Datei oder eines Rests");
  const pfad = datei ? a.dateiPfad(name) : a.restPfad(name);
  const wurzel = a.wurzel();
  const teile = relative(wurzel, dirname(pfad)).split(sep);
  for (const [i] of teile.entries()) if (!(await echterOrdner(join(wurzel, ...teile.slice(0, i + 1))))) return undefined;
  const info = await lstat(pfad).catch(ohneFehlend);
  if (!info?.isFile()) return undefined;
  const angaben = { groesse: info.size, geaendert: info.mtime };
  if (!datei) return { art: "rest", name, ...angaben };
  return a.verschluesselung ? { art: "verschluesselt", name, ...angaben } : { art: "datei", sha256: name.slice(3), ...angaben };
}

/**
 * Ob der Schlüssel `id` nicht zum Bestand passt, eine fehlende Datei also als beschädigt gilt: Unter seiner Kennung liegt
 * keine Datei, unter einer anderen schon; Reste zählen nicht. Vor der ersten Datei unter einer neuen Kennung und nach der
 * letzten unter der alten gilt das auch beim Wechsel des Schlüssels. Liest nur unter enc, bis zur ersten Datei; lässt
 * sich dort ein Ordner nicht lesen, passt der Schlüssel.
 */
export async function nurAndereSchluessel(a: Ablage, id: string): Promise<boolean> {
  const enc = join(a.wurzel(), "enc");
  const datei = async (kennung: string) => {
    for await (const eintrag of verschluesselte(a.wurzel(), kennung)) if (eintrag.art !== "rest") return true;
    return false;
  };
  try {
    if (!(await echterOrdner(enc)) || ((await echterOrdner(join(enc, id))) && (await datei(id)))) return false;
    for await (const ordner of eintraege(enc)) {
      if (ordner.name !== id && ordner.isDirectory() && KENNUNG.test(ordner.name) && (await datei(ordner.name))) return true;
    }
    return false;
  } catch {
    return false;
  }
}

/** Ob unverschlüsselte Dateien liegen und unter welchen Schlüsseln verschlüsselte; je Teil bis zum ersten Eintrag */
export async function inhalt(a: Ablage): Promise<{ unverschluesselt: boolean; verschluesselt: string[] }> {
  const wurzel = a.wurzel();
  const verschluesselt: string[] = [];
  if (await echterOrdner(join(wurzel, "enc"))) {
    for await (const ordner of eintraege(join(wurzel, "enc"))) {
      if (ordner.isDirectory() && KENNUNG.test(ordner.name) && (await etwas(verschluesselte(wurzel, ordner.name)))) verschluesselt.push(ordner.name);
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
