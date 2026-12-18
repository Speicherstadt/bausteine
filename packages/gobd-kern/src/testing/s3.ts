import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { type S3Ziel, s3Aufruf } from "../objektspeicher/anfrage.ts";
import type { Verschluesselung } from "../objektspeicher/index.ts";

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

/**
 * Verschlüsselung für die Tests: AES-256-GCM mit dem Namen als zusätzlichen Daten, Namen als HMAC des Hashes. Die Apps
 * nehmen dafür `@speicherstadt/secrets`; hier genügt, dass ein verändertes, verschobenes oder mit anderem Schlüssel
 * geschriebenes Objekt nicht aufgeht.
 */
export function testVerschluesselung(schluessel = randomBytes(32)): Verschluesselung {
  return {
    name: (sha256) => `t1/${createHmac("sha256", schluessel).update(sha256).digest("hex")}`,
    verschluesseln(klartext, name) {
      const nonce = randomBytes(12);
      const chiffre = createCipheriv("aes-256-gcm", schluessel, nonce).setAAD(Buffer.from(name));
      const inhalt = Buffer.concat([chiffre.update(klartext), chiffre.final()]);
      return Buffer.concat([nonce, chiffre.getAuthTag(), inhalt]);
    },
    entschluesseln(chiffrat, name) {
      try {
        const daten = Buffer.from(chiffrat);
        const entschluessler = createDecipheriv("aes-256-gcm", schluessel, daten.subarray(0, 12)).setAAD(Buffer.from(name));
        entschluessler.setAuthTag(daten.subarray(12, 28));
        return Buffer.concat([entschluessler.update(daten.subarray(28)), entschluessler.final()]);
      } catch {
        return undefined;
      }
    },
  };
}
