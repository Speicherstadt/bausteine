import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { hashUnter, kennung } from "../schema.ts";
import { sha256Of } from "../sha256.ts";
import type { Ablage } from "./ablage.ts";
import { nurAndereSchluessel } from "./auflisten.ts";

/** Dateien: Besitzer schreibt, die Gruppe liest (etwa ein Backup), andere nichts */
const DATEI_RECHTE = 0o640;
/**
 * Ordner, die `speichern` anlegt: für dieselben offen wie die Dateien, schreiben darf nur der Besitzer. Wer in einen
 * Ordner schreiben darf, löscht oder ersetzt die Dateien darin, gleich welche Rechte sie haben.
 */
const ORDNER_RECHTE = 0o750;

/** Der Klartext einer Datei, wie sie liegt; verschlüsselt `undefined`, wenn sie sich nicht öffnen lässt */
const klartext = (a: Ablage, roh: Uint8Array, name: string) => (a.verschluesselung ? a.verschluesselung.entschluesseln(roh, name) : roh);

const beschaedigt = (a: Ablage, was: string) => new Error(`${a.bezeichnung} ${was} ist beschädigt`);

const falscherSchluessel = async (a: Ablage) => a.verschluesselung !== undefined && (await nurAndereSchluessel(a, kennung(a.verschluesselung)));

/** Liest die Datei; fehlt sie bei einem falschen Schlüssel, wirft es wie bei einer beschädigten */
const lesen = (a: Ablage, pfad: string, was: string) =>
  readFile(pfad).catch(async (error: unknown) => {
    throw (error as NodeJS.ErrnoException).code === "ENOENT" && (await falscherSchluessel(a)) ? beschaedigt(a, was) : error;
  });

const istInhalt = (a: Ablage, roh: Uint8Array, name: string, sha256: string) => {
  const bytes = klartext(a, roh, name);
  return bytes !== undefined && sha256Of(bytes) === sha256;
};

/**
 * Schreibt die Datei, falls sie noch nicht (unbeschädigt) liegt; atomar über eine temporäre Datei, mit fsync, damit
 * nach einem Absturz keine leere Datei unter dem Namen liegt. Verschlüsselt wird eine vorhandene Datei dafür geöffnet.
 */
export async function speichern(a: Ablage, bytes: Uint8Array): Promise<string> {
  const sha256 = sha256Of(bytes);
  const name = a.name(sha256);
  await ablegen(a, sha256, name, a.pfad(name), () => (a.verschluesselung ? a.verschluesselung.verschluesseln(bytes, name) : bytes));
  return sha256;
}

/** Wie `speichern`, aber mit den Bytes, wie sie unter `name` liegen sollen; nur, wenn sie die Datei unter dem Namen sind */
export async function rohSpeichern(a: Ablage, name: string, roh: Uint8Array): Promise<string> {
  const ziel = a.dateiPfad(name);
  // Eine eigene Kopie: Geschrieben wird erst nach dem Nachsehen, dann zählen die geprüften Bytes
  const bytes = Uint8Array.from(roh);
  const sha256 = hashUnter(name, bytes, a.verschluesselung);
  if (!sha256) throw beschaedigt(a, name);
  await ablegen(a, sha256, name, ziel, () => bytes);
  return sha256;
}

/** Die Datei unter `name`, wie sie liegt, geprüft wie in `laden` */
export async function rohLaden(a: Ablage, name: string): Promise<Buffer> {
  const roh = await lesen(a, a.dateiPfad(name), name);
  if (!hashUnter(name, roh, a.verschluesselung)) throw beschaedigt(a, name);
  return roh;
}

async function ablegen(a: Ablage, sha256: string, name: string, ziel: string, inhalt: () => Uint8Array): Promise<void> {
  const intakt = await readFile(ziel).then(
    (vorhanden) => istInhalt(a, vorhanden, name, sha256),
    () => false,
  );
  if (!intakt) await atomarSchreiben(ziel, inhalt());
}

/** Der Ordner und die darüber bis einschließlich `oben`; an der Wurzel des Dateisystems ist Schluss */
const bisHinauf = (ordner: string, oben: string): string[] =>
  ordner === oben || dirname(ordner) === ordner ? [ordner] : [ordner, ...bisHinauf(dirname(ordner), oben)];

async function ordnerSichern(ordner: string): Promise<void> {
  const handle = await open(ordner, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function atomarSchreiben(ziel: string, bytes: Uint8Array): Promise<void> {
  const ordner = resolve(dirname(ziel));
  // Die Rechte gelten für jeden Ordner, der hier entsteht, auch die Wurzel; ein vorhandener behält seine. Zurück kommt
  // der oberste neu angelegte Ordner, ohne neuen `undefined` (Node.js, fsPromises.mkdir)
  const ersterNeuer = await mkdir(ordner, { recursive: true, mode: ORDNER_RECHTE });
  const tmp = `${ziel}.${randomBytes(6).toString("hex")}.tmp`;
  const datei = await open(tmp, "w", DATEI_RECHTE);
  try {
    await datei.writeFile(bytes);
    await datei.sync();
  } finally {
    await datei.close();
  }
  await rename(tmp, ziel);
  // fsync auf einen Ordner lehnt Windows ab (EPERM); dort entfällt dieser Schritt (nur für die Entwicklung unter Windows)
  if (process.platform === "win32") return;
  // Ein neuer Eintrag überlebt einen Absturz erst mit fsync auf seinen Ordner (fsync(2), DESCRIPTION): die Datei in
  // ihrem Ordner, jeder neu angelegte Ordner in dem darüber
  const ordnerListe = ersterNeuer === undefined ? [ordner] : bisHinauf(ordner, dirname(resolve(ersterNeuer)));
  await Promise.all(ordnerListe.map(ordnerSichern));
}

export async function laden(a: Ablage, sha256: string): Promise<Buffer> {
  const name = a.name(sha256);
  const bytes = klartext(a, await lesen(a, a.pfad(name), sha256), name);
  if (!bytes || sha256Of(bytes) !== sha256) throw beschaedigt(a, sha256);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Unverschlüsselt gestreamt; verschlüsselt liegt die Datei dafür ganz im Speicher, denn sie geht nur ganz auf */
export async function pruefen(a: Ablage, sha256: string): Promise<"ok" | "fehlt" | "beschädigt"> {
  const name = a.name(sha256);
  try {
    if (a.verschluesselung) return istInhalt(a, await readFile(a.pfad(name)), name, sha256) ? "ok" : "beschädigt";
    const hash = createHash("sha256");
    for await (const teil of createReadStream(a.pfad(name))) hash.update(teil as Buffer);
    return hash.digest("hex") === sha256 ? "ok" : "beschädigt";
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return (await falscherSchluessel(a)) ? "beschädigt" : "fehlt";
  }
}
