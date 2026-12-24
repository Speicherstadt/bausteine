import { KENNUNG, kennung, VERSCHLUESSELT } from "../schema.ts";
import { s3Fehler } from "./anfrage.ts";
import { type Kontext, verwerfen } from "./kontext.ts";
import type { Objekteintrag } from "./typen.ts";
import { xmlAbschnitte, xmlWert } from "./xml.ts";

/** Prüfobjekt von `zugangPruefen`; außerhalb beider Schemata, `auflisten` übergeht es */
const PRUEFOBJEKT = "gobd-kern-zugang";
/** Inhalt des Prüfobjekts; liegt so schon in Buckets, also nie ändern */
export const PRUEFTEXT = "Prüfobjekt von gobd-kern: Schreiben und Lesen im Bucket gehen.\n";

/**
 * Die Seiten von ListObjectsV2 als XML. Nennt der Dienst ein Fortsetzungstoken zum zweiten Mal, wirft sie, statt ohne
 * Ende weiterzufragen.
 */
async function* seiten(k: Kontext, query: [string, string][]): AsyncGenerator<string> {
  const was = `Bucket ${k.ziel.bucket} auflisten`;
  const gesehen = new Set<string>();
  let weiter: string | undefined;
  do {
    const fortsetzung: [string, string][] = weiter ? [["continuation-token", weiter]] : [];
    const antwort = await k.aufruf({ methode: "GET", query: [["list-type", "2"], ...query, ...fortsetzung] });
    if (!antwort.ok) throw await s3Fehler(antwort, was, k.ziel);
    const text = await antwort.text();
    yield text;
    weiter = xmlWert(text, "IsTruncated") === "true" ? xmlWert(text, "NextContinuationToken") : undefined;
    if (weiter !== undefined && gesehen.has(weiter)) throw new Error(`${was}: der Dienst nennt dasselbe Fortsetzungstoken noch einmal`);
    if (weiter !== undefined) gesehen.add(weiter);
  } while (weiter);
}

export async function* auflisten(k: Kontext): AsyncGenerator<Objekteintrag> {
  const praefix: [string, string][] = k.verschluesselung ? [["prefix", `${VERSCHLUESSELT}${kennung(k.verschluesselung)}/`]] : [];
  for await (const seite of seiten(k, praefix)) {
    for (const abschnitt of xmlAbschnitte(seite, "Contents")) {
      const objekt = xmlWert(abschnitt, "Key");
      if (objekt === undefined || !k.eigen(objekt)) continue;
      const geaendert = new Date(xmlWert(abschnitt, "LastModified") ?? Number.NaN);
      yield k.eintrag(objekt, Number(xmlWert(abschnitt, "Size")), geaendert, xmlWert(abschnitt, "ETag") ?? "");
    }
  }
}

export async function nachsehen(k: Kontext, objekt: string): Promise<Objekteintrag | undefined> {
  const name = k.eigenerName(objekt);
  const was = `${k.bezeichnung} ${objekt} nachsehen`;
  const antwort = await k.aufruf({ methode: "HEAD", name });
  await verwerfen(antwort);
  if (!antwort.ok) {
    // Eine Antwort auf HEAD hat keinen Inhalt, also keinen Grund (AWS S3 API Reference, HeadObject: „not possible to
    // retrieve the exact exception“). Ein GET auf das erste Byte liest ihn: Nur NoSuchKey heißt, das Objekt fehlt; ein
    // fehlender Bucket oder ein abgelehnter Zugang ist ein Fehler.
    const grund = await k.aufruf({ methode: "GET", name, kopf: { range: "bytes=0-0" } });
    if (grund.ok) {
      await verwerfen(grund);
      throw await s3Fehler(antwort, was, k.ziel);
    }
    const fehler = await s3Fehler(grund, was, k.ziel);
    if (fehler.code === "NoSuchKey") return undefined;
    throw fehler;
  }
  const { headers } = antwort;
  const geaendert = new Date(headers.get("last-modified") ?? Number.NaN);
  return k.eintrag(objekt, Number(headers.get("content-length")), geaendert, headers.get("etag") ?? "");
}

export async function zugangPruefen(k: Kontext): Promise<void> {
  const was = `Zugang zum Bucket ${k.ziel.bucket} prüfen`;
  const inhalt = new TextEncoder().encode(PRUEFTEXT);
  const kopf = { "if-none-match": "*", "content-type": "text/plain; charset=utf-8" };
  const geschrieben = await k.aufruf({ methode: "PUT", name: PRUEFOBJEKT, inhalt, kopf });
  if (!geschrieben.ok && geschrieben.status !== 412) throw await s3Fehler(geschrieben, was, k.ziel);
  await verwerfen(geschrieben);
  const gelesen = await k.aufruf({ methode: "GET", name: PRUEFOBJEKT });
  if (!gelesen.ok) throw await s3Fehler(gelesen, was, k.ziel);
  // Ein Dienst, der auf alles 200 sagt (etwa ein falsch eingetragener Proxy), bestünde die Prüfung sonst
  if ((await gelesen.text()) !== PRUEFTEXT) throw new Error(`${was}: der Dienst liefert unter ${PRUEFOBJEKT} etwas anderes als das Prüfobjekt`);
}

export async function versionierung(k: Kontext): Promise<"an" | "ausgesetzt" | "aus"> {
  const antwort = await k.aufruf({ methode: "GET", query: [["versioning", ""]] });
  if (!antwort.ok) throw await s3Fehler(antwort, `Versionierung des Buckets ${k.ziel.bucket} abfragen`, k.ziel);
  const status = xmlWert(await antwort.text(), "Status");
  return status === "Enabled" ? "an" : status === "Suspended" ? "ausgesetzt" : "aus";
}

/** Die Präfixe einer Ebene (CommonPrefixes), etwa `ab/` und `enc/` oder unter `enc/` die Ordner der Schlüssel */
async function* ebene(k: Kontext, query: [string, string][]): AsyncGenerator<string> {
  for await (const seite of seiten(k, [...query, ["delimiter", "/"]])) {
    for (const abschnitt of xmlAbschnitte(seite, "CommonPrefixes")) yield xmlWert(abschnitt, "Prefix") ?? "";
  }
}

/** Aus der obersten Ebene; die Kennungen der Schlüssel aus einer zweiten Liste unter enc/, nur wenn es enc/ gibt */
export async function inhalt(k: Kontext): Promise<{ unverschluesselt: boolean; verschluesselt: string[] }> {
  const oben = { unverschluesselt: false, verschluesselt: false };
  for await (const praefix of ebene(k, [])) {
    if (praefix === VERSCHLUESSELT) oben.verschluesselt = true;
    if (/^[0-9a-f]{2}\/$/.test(praefix)) oben.unverschluesselt = true;
  }
  const ids: string[] = [];
  if (oben.verschluesselt) for await (const id of kennungen(k)) ids.push(id);
  return { unverschluesselt: oben.unverschluesselt, verschluesselt: ids.sort() };
}

/** Die Kennungen unter enc/, aus den Präfixen enc/<id>/ */
async function* kennungen(k: Kontext): AsyncGenerator<string> {
  for await (const praefix of ebene(k, [["prefix", VERSCHLUESSELT]])) {
    const id = praefix.slice(VERSCHLUESSELT.length).replace(/\/$/, "");
    if (praefix.endsWith("/") && KENNUNG.test(id)) yield id;
  }
}

/**
 * Wie `nurAndereSchluessel` im Dateisystem, mit einer Liste: unter enc/ andere Kennungen, die eigene nicht. Lässt der
 * Dienst nicht auflisten, passt der Schlüssel.
 */
export async function nurAndereSchluessel(k: Kontext, id: string): Promise<boolean> {
  try {
    let andere = false;
    for await (const kennung of kennungen(k)) {
      if (kennung === id) return false;
      andere = true;
    }
    return andere;
  } catch {
    return false;
  }
}
