import { dateiname, imSchema, KLAR, type Verschluesselung } from "../schema.ts";
import { type S3Aufruf, type S3Ziel, s3Aufruf } from "./anfrage.ts";
import type { Objekteintrag, ObjektspeicherOptionen } from "./typen.ts";

/** Was die Teile des Objektspeichers teilen: Ziel, Anfragen und das Schema der Namen */
export interface Kontext {
  ziel: S3Ziel;
  bezeichnung: string;
  verschluesselung?: Verschluesselung | undefined;
  aufruf(anfrage: S3Aufruf): Promise<Response>;
  /** Name eines Objekts zu einem Hash */
  name(sha256: string): string;
  /** Ob ein Name zum Schema dieses Speichers gehört: unverschlüsselt, oder verschlüsselt unter dem eigenen Schlüssel */
  eigen(name: string): boolean;
  /** Der Name, wenn er zum Schema gehört; sonst ein Fehler, damit nichts außerhalb gelesen oder gelöscht wird */
  eigenerName(name: string): string;
  eintrag(name: string, groesse: number, geaendert: Date, etag: string): Objekteintrag;
}

export function kontext(optionen: ObjektspeicherOptionen): Kontext {
  const { bezeichnung = "Datei", verschluesselung, ...ziel } = optionen;
  const eigen = (objekt: string) => imSchema(objekt, verschluesselung);
  return {
    ziel,
    bezeichnung,
    verschluesselung,
    aufruf: (anfrage) => s3Aufruf(ziel, anfrage),
    name: (sha256) => dateiname(sha256, verschluesselung),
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
