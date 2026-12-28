import { createHash, createHmac } from "node:crypto";

/**
 * Signatur einer Anfrage an S3 nach AWS Signature Version 4 im Kopf `Authorization`, wie sie jeder S3-kompatible Dienst
 * prüft. Eigener Code statt des S3-Clients von Bun, weil der weder bedingt schreiben (`If-None-Match`) noch Einstellungen
 * des Buckets abfragen kann (Versionierung). Quelle: AWS IAM User Guide, „Create a signed AWS API request“
 * (https://docs.aws.amazon.com/IAM/latest/UserGuide/create-signed-request.html), und die Testsuite in awslabs/aws-c-auth
 * (tests/aws-signing-test-suite/v4, Commit 24bae874), gegen die `signatur.test.ts` prüft.
 */

export interface Zugang {
  /** Access Key ID */
  schluesselId: string;
  /** Secret Access Key */
  geheimnis: string;
  /** Nur bei befristeten Zugängen (STS) */
  sitzungstoken?: string;
}

export interface Anfrage {
  methode: string;
  /** Host, wie ihn `fetch` sendet: mit Port, wenn er nicht der übliche ist */
  host: string;
  /** Pfad, nicht kodiert; S3 kodiert ihn genau einmal und normalisiert ihn nicht */
  pfad: string;
  /** Parameter, nicht kodiert */
  query?: [string, string][] | undefined;
  /** Weitere Kopfzeilen; alle werden mitsigniert */
  kopf?: Record<string, string>;
  /** SHA-256 des Inhalts als Hex, beim leeren Inhalt der des leeren Texts */
  inhaltHash: string;
}

export interface Bereich {
  region: string;
  /** Bei S3 „s3“ */
  dienst: string;
  zeit: Date;
}

const NICHT_RESERVIERT = /[A-Za-z0-9\-_.~]/;

/** URI-Kodierung nach SigV4: alles außer A–Z, a–z, 0–9 und `-_.~` als %XX der UTF-8-Bytes, groß geschrieben */
export function kodieren(text: string, schraegstrichBehalten = false): string {
  let ergebnis = "";
  for (const zeichen of text) {
    if (NICHT_RESERVIERT.test(zeichen) || (schraegstrichBehalten && zeichen === "/")) ergebnis += zeichen;
    else for (const byte of new TextEncoder().encode(zeichen)) ergebnis += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return ergebnis;
}

/** Die Parameter, kodiert und nach Name, dann Wert sortiert, wie in der kanonischen Anfrage und in der Adresse */
export function queryText(query: [string, string][] = []): string {
  return query
    .map(([name, wert]) => [kodieren(name), kodieren(wert)] as const)
    .sort(([a, x], [b, y]) => (a < b ? -1 : a > b ? 1 : x < y ? -1 : x > y ? 1 : 0))
    .map(([name, wert]) => `${name}=${wert}`)
    .join("&");
}

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const hmac = (schluessel: Buffer | string, text: string) => createHmac("sha256", schluessel).update(text, "utf8").digest();

/**
 * Gibt die Kopfzeilen der signierten Anfrage zurück, klein geschrieben: die übergebenen, `x-amz-date`, bei einem Token
 * `x-amz-security-token` und `authorization`. `host` gehört zur Signatur, steht aber nicht darin: Ihn setzt `fetch` aus
 * der Adresse, die deshalb denselben Host haben muss.
 */
export function signieren(anfrage: Anfrage, zugang: Zugang, bereich: Bereich): Record<string, string> {
  const zeitpunkt = bereich.zeit
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}/, "");
  const tag = zeitpunkt.slice(0, 8);
  const kopf: Record<string, string> = {};
  for (const [name, wert] of Object.entries(anfrage.kopf ?? {})) kopf[name.toLowerCase()] = wert;
  kopf["x-amz-date"] = zeitpunkt;
  if (zugang.sitzungstoken) kopf["x-amz-security-token"] = zugang.sitzungstoken;

  const signiert: Record<string, string> = { ...kopf, host: anfrage.host };
  const namen = Object.keys(signiert).sort();
  const kanonisch = [
    anfrage.methode,
    kodieren(anfrage.pfad, true),
    queryText(anfrage.query),
    ...namen.map((name) => `${name}:${signiert[name]?.trim().replace(/ +/g, " ")}`),
    "",
    namen.join(";"),
    anfrage.inhaltHash,
  ].join("\n");
  const geltung = `${tag}/${bereich.region}/${bereich.dienst}/aws4_request`;
  const zuSignieren = ["AWS4-HMAC-SHA256", zeitpunkt, geltung, sha256Hex(kanonisch)].join("\n");
  const schluessel = [tag, bereich.region, bereich.dienst, "aws4_request"].reduce<Buffer | string>(
    (bisher, teil) => hmac(bisher, teil),
    `AWS4${zugang.geheimnis}`,
  );
  const signatur = hmac(schluessel, zuSignieren).toString("hex");
  kopf.authorization = `AWS4-HMAC-SHA256 Credential=${zugang.schluesselId}/${geltung}, SignedHeaders=${namen.join(";")}, Signature=${signatur}`;
  return kopf;
}
