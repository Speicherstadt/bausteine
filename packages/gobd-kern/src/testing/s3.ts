import { randomBytes } from "node:crypto";
import { type S3Ziel, s3Aufruf } from "../objektspeicher/anfrage.ts";

/*
 * S3 für die Tests von objektspeicher: TEST_S3_URL wie aus scripts/garage-test.sh,
 * http://<Access Key ID>:<Secret>@<host>:<port>/<bucket>?region=<region>. Ohne die Variable überspringen sich die Tests.
 */
function zielAus(url: string | undefined): S3Ziel | undefined {
  if (!url) return undefined;
  const adresse = new URL(url);
  return {
    endpunkt: `${adresse.protocol}//${adresse.host}`,
    region: adresse.searchParams.get("region") ?? "us-east-1",
    bucket: adresse.pathname.slice(1),
    zugang: { schluesselId: decodeURIComponent(adresse.username), geheimnis: decodeURIComponent(adresse.password) },
  };
}

export const testZiel = zielAus(process.env.TEST_S3_URL);

/** Inhalt, den es im Bucket noch nicht gibt */
export const neuerInhalt = (text = "Beleg") => new TextEncoder().encode(`${text} ${randomBytes(12).toString("hex")}`);

/** Liest oder schreibt im Bucket am Speicher vorbei, wie jemand mit Zugang zum Bucket */
export async function vorbei(ziel: S3Ziel, name: string, inhalt?: Uint8Array): Promise<Uint8Array | undefined> {
  const antwort = await s3Aufruf(ziel, inhalt ? { methode: "PUT", name, inhalt } : { methode: "GET", name });
  if (!antwort.ok) throw new Error(`${name}: ${antwort.status} ${await antwort.text()}`);
  return inhalt ? undefined : new Uint8Array(await antwort.arrayBuffer());
}
