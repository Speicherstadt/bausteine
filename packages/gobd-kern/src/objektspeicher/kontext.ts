import { type S3Aufruf, type S3Ziel, s3Aufruf } from "./anfrage.ts";
import type { Objekteintrag, ObjektspeicherOptionen, Verschluesselung } from "./typen.ts";

const HASH = /^[0-9a-f]{64}$/;
/** Unverschlüsselt liegt eine Datei wie im Dateisystem unter ab/abcdef… */
export const KLAR = /^([0-9a-f]{2})\/\1[0-9a-f]{62}$/;
/** Alle verschlüsselten Objekte liegen unter diesem Präfix; daran sieht `inhalt`, was im Bucket liegt */
export const VERSCHLUESSELT = "enc/";
/** Name hinter `enc/`: Teile aus A–Z, a–z, 0–9, `-` und `_`, mit `/` getrennt; kein `.`, damit kein Teil `..` ist */
const INNEN = /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/;

/** Was die Teile des Objektspeichers teilen: Ziel, Anfragen und das Schema der Namen */
export interface Kontext {
  ziel: S3Ziel;
  bezeichnung: string;
  verschluesselung?: Verschluesselung;
  aufruf(anfrage: S3Aufruf): Promise<Response>;
  /** Name eines Objekts zu einem Hash */
  name(sha256: string): string;
  /** Ob ein Name zum Schema dieses Speichers gehört (unverschlüsselt oder verschlüsselt) */
  eigen(name: string): boolean;
  /** Der Name, wenn er zum Schema gehört; sonst ein Fehler, damit nichts außerhalb gelesen oder gelöscht wird */
  eigenerName(name: string): string;
  eintrag(name: string, groesse: number, geaendert: Date, etag: string): Objekteintrag;
}

export function kontext(optionen: ObjektspeicherOptionen): Kontext {
  const { bezeichnung = "Datei", verschluesselung, ...ziel } = optionen;
  const eigen = (objekt: string) =>
    verschluesselung ? objekt.startsWith(VERSCHLUESSELT) && INNEN.test(objekt.slice(VERSCHLUESSELT.length)) : KLAR.test(objekt);
  return {
    ziel,
    bezeichnung,
    verschluesselung,
    aufruf: (anfrage) => s3Aufruf(ziel, anfrage),
    name(sha256) {
      if (!HASH.test(sha256)) throw new Error("Ungültiger Hash");
      if (!verschluesselung) return `${sha256.slice(0, 2)}/${sha256}`;
      const innen = verschluesselung.name(sha256);
      if (!INNEN.test(innen)) throw new Error("Ungültiger Name aus der Verschlüsselung");
      return `${VERSCHLUESSELT}${innen}`;
    },
    eigen,
    eigenerName(objekt) {
      if (!eigen(objekt)) throw new Error("Ungültiger Name eines Objekts");
      return objekt;
    },
    eintrag: (objekt, groesse, geaendert, etag) =>
      KLAR.test(objekt) ? { name: objekt, sha256: objekt.slice(3), groesse, geaendert, etag } : { name: objekt, groesse, geaendert, etag },
  };
}

/** Liest den Rest einer Antwort nicht mehr, damit die Verbindung frei wird */
export async function verwerfen(antwort: Response): Promise<void> {
  await antwort.body?.cancel();
}
