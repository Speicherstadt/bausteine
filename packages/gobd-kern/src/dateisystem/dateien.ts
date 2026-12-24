import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { type FileHandle, mkdir, open, readFile, rename, utimes } from "node:fs/promises";
import { dirname, parse } from "node:path";
import { hashUnter, kennung } from "../schema.ts";
import { sha256Of } from "../sha256.ts";
import type { Ablage } from "./ablage.ts";
import { nurAndereSchluessel } from "./auflisten.ts";

/** Dateien: Besitzer schreibt, die Gruppe liest (etwa ein Backup), andere nichts */
const DATEI_RECHTE = 0o640;
/**
 * Ordner, die `speichern` anlegt, auch die Wurzel (ein vorhandener behält seine Rechte): für dieselben offen wie die
 * Dateien, schreiben darf nur der Besitzer. Wer in einen Ordner schreiben darf, löscht oder ersetzt die Dateien darin,
 * gleich welche Rechte sie haben.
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
 * Liegt sie schon, bleibt ihr Inhalt, ihre letzte Änderung wird jetzt, und sie und ihre Ordner werden wie nach dem
 * Schreiben per fsync gesichert.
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
  // Dass sie liegt, heißt nicht, dass sie einen Absturz übersteht: Ein Aufruf kann nach dem Umbenennen vor seinem fsync
  // abgebrochen sein oder noch laufen, oder sie kam von außen. Ebenso können die Ordner über der Wurzel ungesichert sein.
  await wurzelAnlegen(a.wurzel());
  await (intakt ? erneuern(ziel) : atomarSchreiben(ziel, inhalt()));
  // Ein neuer Eintrag überlebt einen Absturz erst mit fsync auf seinen Ordner (fsync(2), DESCRIPTION). Gesichert wird
  // jeder Ordner bis zur Wurzel, nicht nur, was dieser Aufruf anlegt: Ein gleichzeitiger oder abgebrochener Aufruf kann
  // einen Ordner auf dem Weg angelegt haben, ohne ihn schon gesichert zu haben
  await Promise.all(bisHinauf(dirname(ziel), a.wurzel()).map(sichern));
}

/**
 * Setzt die letzte Änderung auf jetzt, damit ein erneut gespeicherter Inhalt wieder unter die Schonfrist der App fällt,
 * und sichert die Datei danach, sodass der fsync die Zeit mitnimmt. Eine bestimmte Zeit setzt nur der Besitzer der Datei
 * (utimensat(2), ERRORS: EPERM); scheitert das, wirft es, denn der neue Verweis wäre sonst ungeschützt.
 */
async function erneuern(pfad: string): Promise<void> {
  const jetzt = new Date();
  await utimes(pfad, jetzt, jetzt);
  await sichern(pfad);
}

/** Der Ordner und die darüber bis einschließlich `oben`; an der Wurzel des Dateisystems ist Schluss */
const bisHinauf = (ordner: string, oben: string): string[] =>
  ordner === oben || dirname(ordner) === ordner ? [ordner] : [ordner, ...bisHinauf(dirname(ordner), oben)];

/**
 * fsync über ein offenes Handle. EINVAL meldet ein Dateisystem ohne fsync, EBADF ein System, das nur sichert, was zum
 * Schreiben offen ist (eine schon liegende Datei ist nur zum Lesen offen): Dann geht es ohne weiter, wie in secrets
 * (`key-file-durable.ts`); PostgreSQL übergeht beide bei Ordnern (`fsync_fname_ext` in `src/backend/storage/file/fd.c`).
 */
const syncUeber = (handle: FileHandle): Promise<void> =>
  handle.sync().catch((error: unknown) => {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "EINVAL" && code !== "EBADF") throw error;
  });

/**
 * fsync auf einen Ordner oder eine Datei, nur zum Lesen geöffnet. Windows lehnt das ab (EPERM), für Ordner wie für
 * Dateien (FlushFileBuffers braucht Schreibrecht am Handle); dort entfällt es (nur für die Entwicklung unter Windows).
 */
async function sichern(pfad: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await open(pfad, "r");
  try {
    await syncUeber(handle);
  } finally {
    await handle.close();
  }
}

/**
 * Über der Wurzel gehört ein Ordner nicht unbedingt der App: Darf sie ihn nicht lesen (EACCES), geht es ohne ihn weiter,
 * wie bei PostgreSQL (`fsync_fname_ext` in `src/backend/storage/file/fd.c`). In der Wurzel bleibt EACCES ein Fehler.
 */
const ordnerUeberWurzelSichern = (ordner: string) =>
  sichern(ordner).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== "EACCES") throw error;
  });

/** Läufe von `wurzelAnlegen`, solange sie laufen */
const wurzelLaeufe = new Map<string, Promise<void>>();
/** Wurzeln, über denen der letzte Lauf dieses Prozesses gelang; der erste davon sicherte jeden Ordner bis ganz oben */
const wurzelnGesichert = new Set<string>();

/**
 * Legt die Wurzel samt fehlender Ordner darüber an. Solange kein Lauf je Prozess und Wurzel gelungen ist, sichert jeder
 * jeden Ordner über ihr bis zur Wurzel des Dateisystems, nicht nur, wo `mkdir` einen Eintrag anlegt: Das meldet es nur
 * dem Aufruf, der anlegt (Node.js, fs.mkdir mit `recursive`; Bun ebenso), und ein früherer Lauf kann zwischen `mkdir`
 * und fsync abgebrochen sein. Danach sichert jeder Lauf die Ordner über der Wurzel, in denen sein `mkdir` einen Eintrag
 * anlegt, etwa wenn die Wurzel im laufenden Prozess neu entsteht; scheitert er, sichert der nächste wieder bis ganz
 * oben. Wer gleichzeitig speichert, wartet auf denselben Lauf.
 */
function wurzelAnlegen(wurzel: string): Promise<void> {
  const laufend = wurzelLaeufe.get(wurzel);
  if (laufend) return laufend;
  const lauf = (async () => {
    // Bis dieser Lauf gelingt, gilt die Wurzel als nicht gesichert
    const warGesichert = wurzelnGesichert.delete(wurzel);
    const ersterNeuer = await mkdir(wurzel, { recursive: true, mode: ORDNER_RECHTE });
    if (dirname(wurzel) === wurzel) return;
    const oben = !warGesichert ? parse(wurzel).root : ersterNeuer && dirname(ersterNeuer);
    if (oben !== undefined) await Promise.all(bisHinauf(dirname(wurzel), oben).map(ordnerUeberWurzelSichern));
    wurzelnGesichert.add(wurzel);
  })().finally(() => wurzelLaeufe.delete(wurzel));
  wurzelLaeufe.set(wurzel, lauf);
  return lauf;
}

/** Schreibt die Datei über eine temporäre, die per fsync gesichert ist, und benennt sie um; die Ordner sichert `ablegen` */
async function atomarSchreiben(ziel: string, bytes: Uint8Array): Promise<void> {
  await mkdir(dirname(ziel), { recursive: true, mode: ORDNER_RECHTE });
  const tmp = `${ziel}.${randomBytes(6).toString("hex")}.tmp`;
  const datei = await open(tmp, "w", DATEI_RECHTE);
  try {
    await datei.writeFile(bytes);
    await syncUeber(datei);
  } finally {
    await datei.close();
  }
  await rename(tmp, ziel);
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
