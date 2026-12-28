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
  verschluesselung?: Verschluesselung | undefined;
  /** Wurzel des Speichers, erst beim Zugriff gelesen */
  wurzel(): string;
  /** Name relativ zur Wurzel, wie im Bucket: ab/abcdef… oder enc/<id>/ab/abcdef… */
  name(sha256: string): string;
  /** Pfad zu einem Namen aus `name` */
  pfad(name: string): string;
  /** Pfad einer Datei unter ihrem Namen, nur im eigenen Schema; sonst ein Fehler, damit nichts außerhalb gelöscht wird */
  dateiPfad(name: string): string;
  /**
   * Ob ein Name genau der eines Rests ist, wie ihn `speichern` hinterlässt: unverschlüsselt `<hash>.<12 hex>.tmp`
   * (ohne Ordner), verschlüsselt `enc/<id>/ab/….<12 hex>.tmp`
   */
  istRest(name: string): boolean;
  /** Pfad eines Rests, nur unter einem Namen nach `istRest`; sonst ein Fehler */
  restPfad(name: string): string;
}

export function ablage({ verzeichnis, bezeichnung = "Datei", verschluesselung }: DateispeicherOptionen): Ablage {
  const wurzel = () => resolve(verzeichnis());
  const pfad = (name: string) => join(wurzel(), ...name.split("/"));
  const istRest = (name: string) => (verschluesselung ? REST_ENDUNG.test(name) && imSchema(name.replace(REST_ENDUNG, ""), verschluesselung) : REST.test(name));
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
    istRest,
    restPfad(name) {
      if (!istRest(name)) throw new Error("Ungültiger Name eines Rests");
      return verschluesselung ? pfad(name) : join(wurzel(), name.slice(0, 2), name);
    },
  };
}
