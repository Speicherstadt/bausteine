import { join, resolve } from "node:path";
import type { DateispeicherOptionen } from "../dateispeicher.ts";
import { dateiname, imSchema, type Verschluesselung } from "../schema.ts";

/** Name eines unverschlüsselten Rests aus `speichern`, ohne Ordner: Hash, sechs Zufallsbytes als Hex, `.tmp` */
export const REST = /^[0-9a-f]{64}\.[0-9a-f]{12}\.tmp$/;
/** Endung, die `speichern` an den Namen der temporären Datei hängt */
const REST_ENDUNG = /\.[0-9a-f]{12}\.tmp$/;

/** Was die Teile des Dateispeichers teilen: Wurzel, Verschlüsselung und Pfade zu den Namen des Schemas */
export interface Ablage {
  bezeichnung: string;
  verschluesselung?: Verschluesselung;
  /** Wurzel des Speichers, erst beim Zugriff gelesen */
  wurzel(): string;
  /** Name relativ zur Wurzel, wie im Bucket: ab/abcdef… oder enc/<id>/… */
  name(sha256: string): string;
  /** Pfad zu einem Namen aus `name` */
  pfad(name: string): string;
  /** Pfad einer Datei unter ihrem Namen, nur im eigenen Schema; sonst ein Fehler, damit nichts außerhalb gelöscht wird */
  dateiPfad(name: string): string;
  /**
   * Pfad eines Rests, nur genau unter dem Namen, den `speichern` erzeugt: unverschlüsselt `<hash>.<12 hex>.tmp`,
   * verschlüsselt `enc/<id>/….<12 hex>.tmp`
   */
  restPfad(name: string): string;
}

export function ablage({ verzeichnis, bezeichnung = "Datei", verschluesselung }: DateispeicherOptionen): Ablage {
  const wurzel = () => resolve(verzeichnis());
  const pfad = (name: string) => join(wurzel(), ...name.split("/"));
  return {
    bezeichnung,
    verschluesselung,
    wurzel,
    name: (sha256) => dateiname(sha256, verschluesselung),
    pfad,
    dateiPfad(name) {
      if (!imSchema(name, verschluesselung)) throw new Error("Ungültiger Name einer Datei");
      return pfad(name);
    },
    restPfad(name) {
      if (!verschluesselung) {
        if (!REST.test(name)) throw new Error("Ungültiger Name eines Rests");
        return join(wurzel(), name.slice(0, 2), name);
      }
      if (!REST_ENDUNG.test(name) || !imSchema(name.replace(REST_ENDUNG, ""), verschluesselung)) throw new Error("Ungültiger Name eines Rests");
      return pfad(name);
    },
  };
}
