import { createHash, randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, open, readFile, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { nurAndereSchluessel } from "../schema.ts";
import { sha256Of } from "../sha256.ts";
import type { Ablage } from "./ablage.ts";
import { inhalt } from "./auflisten.ts";

/** Dateien: Besitzer schreibt, die Gruppe liest (etwa ein Backup), andere nichts */
const DATEI_RECHTE = 0o640;
/**
 * Ordner, die `speichern` anlegt: für dieselben offen wie die Dateien, schreiben darf nur der Besitzer. Wer in einen
 * Ordner schreiben darf, löscht oder ersetzt die Dateien darin, gleich welche Rechte sie haben.
 */
const ORDNER_RECHTE = 0o750;

/** Der Klartext einer Datei, wie sie liegt; verschlüsselt `undefined`, wenn sie sich nicht öffnen lässt */
const klartext = (a: Ablage, roh: Uint8Array, name: string) => (a.verschluesselung ? a.verschluesselung.entschluesseln(roh, name) : roh);

const beschaedigt = (a: Ablage, sha256: string) => new Error(`${a.bezeichnung} ${sha256} ist beschädigt`);

/** Eine fehlende Datei, während verschlüsselte nur unter anderen Schlüsseln liegen: Der Schlüssel ist falsch */
const falscherSchluessel = async (a: Ablage) =>
  a.verschluesselung !== undefined && nurAndereSchluessel(a.verschluesselung.id, (await inhalt(a)).verschluesselt);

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
  const ziel = a.pfad(name);
  const intakt = await readFile(ziel).then(
    (vorhanden) => istInhalt(a, vorhanden, name, sha256),
    () => false,
  );
  if (!intakt) await atomarSchreiben(ziel, a.verschluesselung ? a.verschluesselung.verschluesseln(bytes, name) : bytes);
  return sha256;
}

async function atomarSchreiben(ziel: string, bytes: Uint8Array): Promise<void> {
  const ordner = dirname(ziel);
  // Die Rechte gelten für jeden Ordner, der hier entsteht, auch die Wurzel; ein vorhandener behält seine
  await mkdir(ordner, { recursive: true, mode: ORDNER_RECHTE });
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
  const handle = await open(ordner, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

export async function laden(a: Ablage, sha256: string): Promise<Buffer> {
  const name = a.name(sha256);
  const roh = await readFile(a.pfad(name)).catch(async (error: unknown) => {
    throw (error as NodeJS.ErrnoException).code === "ENOENT" && (await falscherSchluessel(a)) ? beschaedigt(a, sha256) : error;
  });
  const bytes = klartext(a, roh, name);
  if (!bytes || sha256Of(bytes) !== sha256) throw beschaedigt(a, sha256);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Unverschlüsselt gestreamt; verschlüsselt liegt die Datei dafür ganz im Speicher, denn sie geht nur ganz auf. Fehlt sie
 * bei einem falschen Schlüssel, ist sie beschädigt.
 */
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
