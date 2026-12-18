import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import type { Verschluesselung } from "../verschluesselung.ts";

/**
 * Verschlüsselung für die Tests von Dateispeicher und Objektspeicher: AES-256-GCM mit dem Namen als zusätzlichen Daten,
 * Namen als HMAC des Hashes. Die Apps nehmen dafür `@speicherstadt/secrets`; hier genügt, dass ein verändertes,
 * verschobenes oder mit anderem Schlüssel geschriebenes Objekt nicht aufgeht.
 */
export function testVerschluesselung(schluessel = randomBytes(32), id = "t1"): Verschluesselung {
  return {
    id,
    name: (sha256) => createHmac("sha256", schluessel).update(sha256).digest("hex"),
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
