import { createHash } from "node:crypto";
import { sha256Of } from "../dateispeicher.ts";
import { s3Fehler } from "./anfrage.ts";
import { type Kontext, verwerfen } from "./kontext.ts";

/** Das Objekt, oder `undefined`, wenn es fehlt; ein fehlender Bucket ist ein Fehler, kein fehlendes Objekt */
async function holen(k: Kontext, objekt: string, was: string): Promise<Response | undefined> {
  const antwort = await k.aufruf({ methode: "GET", name: objekt });
  if (antwort.ok) return antwort;
  const fehler = await s3Fehler(antwort, was, k.ziel);
  if (fehler.code === "NoSuchKey") return undefined;
  throw fehler;
}

const klartext = (k: Kontext, roh: Uint8Array, objekt: string) => (k.verschluesselung ? k.verschluesselung.entschluesseln(roh, objekt) : roh);

export async function speichern(k: Kontext, bytes: Uint8Array): Promise<string> {
  const sha256 = sha256Of(bytes);
  const objekt = k.name(sha256);
  const was = `${k.bezeichnung} ${sha256} speichern`;
  // Erst nachsehen, dann bedingt schreiben: Nicht jeder Dienst beachtet If-None-Match (Garage überschreibt). Schreiben
  // dort zwei zugleich dieselbe Datei, liegt danach derselbe Inhalt, verschlüsselt mit anderer Nonce.
  const vorhanden = await k.aufruf({ methode: "HEAD", name: objekt });
  await verwerfen(vorhanden);
  if (vorhanden.ok) return sha256;
  if (vorhanden.status !== 404) throw await s3Fehler(vorhanden, was, k.ziel);
  const inhalt = k.verschluesselung ? k.verschluesselung.verschluesseln(bytes, objekt) : bytes;
  const kopf = { "if-none-match": "*", "content-type": "application/octet-stream" };
  for (let versuch = 1; ; versuch++) {
    const antwort = await k.aufruf({ methode: "PUT", name: objekt, inhalt, kopf });
    // 412: inzwischen geschrieben; 409: ein anderes bedingtes Schreiben auf denselben Namen lief noch
    if (antwort.ok || antwort.status === 412) {
      await verwerfen(antwort);
      return sha256;
    }
    if (antwort.status !== 409 || versuch === 3) throw await s3Fehler(antwort, was, k.ziel);
    await verwerfen(antwort);
  }
}

export async function laden(k: Kontext, sha256: string): Promise<Buffer> {
  const objekt = k.name(sha256);
  const antwort = await holen(k, objekt, `${k.bezeichnung} ${sha256} laden`);
  if (!antwort) {
    throw Object.assign(new Error(`ENOENT: ${k.bezeichnung} ${sha256} fehlt im Bucket ${k.ziel.bucket}`), { code: "ENOENT" });
  }
  const bytes = klartext(k, new Uint8Array(await antwort.arrayBuffer()), objekt);
  if (!bytes || sha256Of(bytes) !== sha256) throw new Error(`${k.bezeichnung} ${sha256} ist beschädigt`);
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export async function pruefen(k: Kontext, sha256: string): Promise<"ok" | "fehlt" | "beschädigt"> {
  const objekt = k.name(sha256);
  const antwort = await holen(k, objekt, `${k.bezeichnung} ${sha256} prüfen`);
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
