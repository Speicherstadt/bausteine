import { createHash } from "node:crypto";
import { sha256Of } from "../dateispeicher.ts";
import { hashUnter, kennung } from "../schema.ts";
import { s3Fehler } from "./anfrage.ts";
import { nurAndereSchluessel } from "./bucket.ts";
import { type Kontext, verwerfen } from "./kontext.ts";

/** Das Objekt, oder `undefined`, wenn es fehlt; ein fehlender Bucket ist ein Fehler, kein fehlendes Objekt */
async function holen(k: Kontext, objekt: string, was: string): Promise<Response | undefined> {
  const antwort = await k.aufruf({ methode: "GET", name: objekt });
  if (antwort.ok) return antwort;
  const fehler = await s3Fehler(antwort, was, k.ziel);
  if (fehler.code === "NoSuchKey") return undefined;
  throw fehler;
}

const falscherSchluessel = async (k: Kontext) => k.verschluesselung !== undefined && (await nurAndereSchluessel(k, kennung(k.verschluesselung)));

const beschaedigt = (k: Kontext, was: string) => new Error(`${k.bezeichnung} ${was} ist beschädigt`);

/** Das Objekt; fehlt es, wirft es mit `code` „ENOENT“, bei einem falschen Schlüssel wie bei einem beschädigten */
async function lesen(k: Kontext, objekt: string, was: string): Promise<Uint8Array> {
  const antwort = await holen(k, objekt, `${k.bezeichnung} ${was} laden`);
  if (antwort) return new Uint8Array(await antwort.arrayBuffer());
  if (await falscherSchluessel(k)) throw beschaedigt(k, was);
  throw Object.assign(new Error(`ENOENT: ${k.bezeichnung} ${was} fehlt im Bucket ${k.ziel.bucket}`), { code: "ENOENT" });
}

const klartext = (k: Kontext, roh: Uint8Array, objekt: string) => (k.verschluesselung ? k.verschluesselung.entschluesseln(roh, objekt) : roh);

export async function speichern(k: Kontext, bytes: Uint8Array): Promise<string> {
  const sha256 = sha256Of(bytes);
  const objekt = k.name(sha256);
  const inhalt = () => (k.verschluesselung ? k.verschluesselung.verschluesseln(bytes, objekt) : bytes);
  await ablegen(k, sha256, inhalt, `${k.bezeichnung} ${sha256} speichern`);
  return sha256;
}

/** Wie `speichern`, aber mit den Bytes, wie sie unter `name` liegen sollen; nur, wenn sie das Objekt unter dem Namen sind */
export async function rohSpeichern(k: Kontext, name: string, roh: Uint8Array): Promise<string> {
  // Eine eigene Kopie: Gesendet wird erst nach dem Nachsehen, dann zählen die geprüften Bytes
  const bytes = Uint8Array.from(roh);
  const sha256 = hashUnter(k.eigenerName(name), bytes, k.verschluesselung);
  if (!sha256) throw beschaedigt(k, name);
  await ablegen(k, sha256, () => bytes, `${k.bezeichnung} ${name} speichern`);
  return sha256;
}

/** Das Objekt unter `name`, wie es liegt, geprüft wie in `laden` */
export async function rohLaden(k: Kontext, name: string): Promise<Buffer> {
  const roh = await lesen(k, k.eigenerName(name), name);
  if (!hashUnter(name, roh, k.verschluesselung)) throw beschaedigt(k, name);
  return Buffer.from(roh.buffer, roh.byteOffset, roh.byteLength);
}

/** Legt `inhalt` unter dem Namen zum Hash ab, falls dort nicht schon das unbeschädigte Objekt liegt */
async function ablegen(k: Kontext, sha256: string, inhalt: () => Uint8Array, was: string): Promise<void> {
  const objekt = k.name(sha256);
  // Erst nachsehen, dann bedingt schreiben: Nicht jeder Dienst beachtet If-None-Match (Garage überschreibt). Schreiben
  // dort zwei zugleich dieselbe Datei, liegt danach derselbe Inhalt, verschlüsselt mit anderer Nonce.
  // Nur „da“ entscheidet. Jede andere Antwort führt zum bedingten Schreiben, auch 403: Ohne s3:ListBucket meldet AWS ein
  // fehlendes Objekt so, und eine Antwort auf HEAD nennt keinen Grund. Den nennt dann der PUT. Quelle: AWS S3 API
  // Reference, HeadObject, „Permissions“.
  const vorhanden = await k.aufruf({ methode: "HEAD", name: objekt });
  await verwerfen(vorhanden);
  // Liegt schon eines, wird es wie im Dateisystem gelesen und geprüft: Ein beschädigtes oder fremdes Objekt unter dem
  // Namen darf keinen Erfolg melden, es wird ersetzt (mit Versionierung bleibt es als älterer Stand). Ein voller Abruf
  // kostet das nur bei einer Dublette, nicht je Upload.
  const befund = vorhanden.ok ? await befundVon(k, sha256, was) : "fehlt";
  if (befund === "ok") return;
  const daten = inhalt();
  const bedingt: Record<string, string> = befund === "fehlt" ? { "if-none-match": "*" } : {};
  const kopf = { ...bedingt, "content-type": "application/octet-stream" };
  for (let versuch = 1; ; versuch++) {
    const antwort = await k.aufruf({ methode: "PUT", name: objekt, inhalt: daten, kopf });
    // 412: Ein anderes bedingtes Schreiben auf denselben Namen war zuerst fertig, die Datei liegt. 409: Ein Löschen
    // desselben Namens wurde fertig, während dieses Schreiben lief; AWS empfiehlt, es zu wiederholen. Quelle: AWS S3 User
    // Guide, „How to prevent object overwrites with conditional writes“.
    if (antwort.ok || antwort.status === 412) {
      await verwerfen(antwort);
      return;
    }
    if (antwort.status !== 409 || versuch === 3) throw await s3Fehler(antwort, was, k.ziel);
    await verwerfen(antwort);
  }
}

export async function laden(k: Kontext, sha256: string): Promise<Buffer> {
  const objekt = k.name(sha256);
  const bytes = klartext(k, await lesen(k, objekt, sha256), objekt);
  if (!bytes || sha256Of(bytes) !== sha256) throw beschaedigt(k, sha256);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export async function pruefen(k: Kontext, sha256: string): Promise<"ok" | "fehlt" | "beschädigt"> {
  const befund = await befundVon(k, sha256, `${k.bezeichnung} ${sha256} prüfen`);
  return befund === "fehlt" && (await falscherSchluessel(k)) ? "beschädigt" : befund;
}

async function befundVon(k: Kontext, sha256: string, was: string): Promise<"ok" | "fehlt" | "beschädigt"> {
  const objekt = k.name(sha256);
  const antwort = await holen(k, objekt, was);
  if (!antwort) return "fehlt";
  if (k.verschluesselung) {
    const bytes = klartext(k, new Uint8Array(await antwort.arrayBuffer()), objekt);
    return bytes && sha256Of(bytes) === sha256 ? "ok" : "beschädigt";
  }
  // Unverschlüsselt gestreamt, ohne die Datei ganz in den Speicher zu laden
  const hash = createHash("sha256");
  const leser = (antwort.body as ReadableStream<Uint8Array>).getReader();
  for (let teil = await leser.read(); !teil.done; teil = await leser.read()) hash.update(teil.value);
  return hash.digest("hex") === sha256 ? "ok" : "beschädigt";
}

export async function loeschen(k: Kontext, objekt: string, was: string): Promise<void> {
  const antwort = await k.aufruf({ methode: "DELETE", name: objekt });
  if (!antwort.ok) throw await s3Fehler(antwort, was, k.ziel);
  await verwerfen(antwort);
}
