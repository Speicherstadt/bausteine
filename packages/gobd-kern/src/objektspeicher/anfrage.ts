import { createHash } from "node:crypto";
import { kodieren, queryText, signieren, type Zugang } from "./signatur.ts";
import { xmlWert } from "./xml.ts";

export interface S3Ziel {
  /** Adresse des Dienstes, etwa `https://s3.eu-central-1.amazonaws.com` oder `http://localhost:3900` */
  endpunkt: string;
  region: string;
  bucket: string;
  zugang: Zugang;
  /**
   * `pfad` (Vorgabe): `<endpunkt>/<bucket>/<name>`, das verstehen alle S3-kompatiblen Dienste. `host`:
   * `<bucket>.<host des endpunkts>/<name>`, für Anbieter, die nur diese Form annehmen.
   */
  adressierung?: "pfad" | "host";
  /** Zeitlimit je Anfrage in Millisekunden; Vorgabe 30 Sekunden */
  zeitlimit?: number;
  /** Ersetzt `fetch`, nur für Tests */
  fetch?: typeof fetch;
}

export interface S3Aufruf {
  methode: "GET" | "PUT" | "HEAD" | "DELETE";
  /** Name des Objekts; ohne Namen geht die Anfrage an den Bucket */
  name?: string;
  query?: [string, string][];
  kopf?: Record<string, string>;
  inhalt?: Uint8Array;
}

/** Fehler einer Anfrage an S3, mit dem Code aus der Antwort (etwa `NoSuchBucket`) und dem HTTP-Status */
export interface S3Fehler extends Error {
  code?: string | undefined;
  status?: number;
}

/** fetch nimmt nur Bytes über einem ArrayBuffer; eine Ansicht auf einen anderen wird kopiert */
const alsArrayBuffer = (bytes: Uint8Array): Uint8Array<ArrayBuffer> =>
  bytes.buffer instanceof ArrayBuffer ? (bytes as Uint8Array<ArrayBuffer>) : new Uint8Array(bytes);

/** Schickt eine signierte Anfrage. Ist der Dienst nicht erreichbar, wirft sie einen Fehler, der die Adresse nennt. */
export async function s3Aufruf(ziel: S3Ziel, aufruf: S3Aufruf): Promise<Response> {
  const basis = new URL(ziel.endpunkt);
  const host = ziel.adressierung === "host" ? `${ziel.bucket}.${basis.host}` : basis.host;
  const name = aufruf.name === undefined ? "" : `/${aufruf.name}`;
  const pfad = `${basis.pathname.replace(/\/$/, "")}${ziel.adressierung === "host" ? name || "/" : `/${ziel.bucket}${name}`}`;
  const inhalt = aufruf.inhalt ?? new Uint8Array();
  const inhaltHash = createHash("sha256").update(inhalt).digest("hex");
  // Content-MD5 bei jedem PUT: Ohne ihn (oder eine Prüfsumme) lehnt AWS jeden Upload in einen Bucket mit
  // Aufbewahrungsfrist aus Object Lock ab, und der Dienst prüft damit den Inhalt beim Empfang. Quelle: AWS S3 API
  // Reference, PutObject, Kopfzeile Content-MD5.
  const md5: Record<string, string> = aufruf.methode === "PUT" ? { "content-md5": createHash("md5").update(inhalt).digest("base64") } : {};
  const kopf = signieren(
    {
      methode: aufruf.methode,
      host,
      pfad,
      query: aufruf.query,
      kopf: { ...aufruf.kopf, ...md5, "x-amz-content-sha256": inhaltHash },
      inhaltHash,
    },
    ziel.zugang,
    { region: ziel.region, dienst: "s3", zeit: new Date() },
  );
  const query = queryText(aufruf.query);
  const adresse = `${basis.protocol}//${host}${kodieren(pfad, true)}${query ? `?${query}` : ""}`;
  try {
    return await (ziel.fetch ?? fetch)(adresse, {
      method: aufruf.methode,
      headers: kopf,
      body: aufruf.methode === "PUT" ? alsArrayBuffer(inhalt) : null,
      redirect: "manual",
      signal: AbortSignal.timeout(ziel.zeitlimit ?? 30_000),
    });
  } catch (error) {
    throw new Error(`Objektspeicher ${basis.origin} nicht erreichbar: ${(error as Error).message}`, { cause: error });
  }
}

/**
 * Macht aus einer Antwort, die nicht `ok` ist, einen Fehler mit dem Code und der Meldung des Dienstes. `was` sagt, was
 * die App tun wollte, etwa „Belegdatei ab12… speichern“.
 */
export async function s3Fehler(antwort: Response, was: string, ziel: S3Ziel): Promise<S3Fehler> {
  const text = antwort.body ? await antwort.text().catch(() => "") : "";
  const code = xmlWert(text, "Code");
  const meldung = xmlWert(text, "Message");
  const grund =
    code === "NoSuchBucket"
      ? `den Bucket ${ziel.bucket} gibt es unter ${new URL(ziel.endpunkt).origin} nicht`
      : code === "InvalidAccessKeyId" || code === "SignatureDoesNotMatch"
        ? `der Dienst lehnt die Zugangsdaten ab`
        : code === "AccessDenied"
          ? `dem Zugang fehlt das Recht dazu`
          : `der Dienst antwortet ${antwort.status}`;
  const fehler: S3Fehler = new Error(`${was}: ${grund}${code ? ` (${code}${meldung ? `: ${meldung}` : ""})` : ""}`);
  fehler.code = code;
  fehler.status = antwort.status;
  return fehler;
}
