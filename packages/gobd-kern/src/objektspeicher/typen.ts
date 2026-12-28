import type { Speicher } from "../dateispeicher.ts";
import type { Verschluesselung } from "../schema.ts";
import type { S3Ziel } from "./anfrage.ts";

export type { Verschluesselung } from "../schema.ts";

export interface ObjektspeicherOptionen extends S3Ziel {
  /** Wort für eine Datei in Fehlermeldungen, etwa „Belegdatei“ */
  bezeichnung?: string;
  /** Ohne Angabe liegt jede Datei Byte für Byte im Bucket; mit ihr verschlüsselt unter enc/<id>/ab/…, wie im Dateisystem */
  verschluesselung?: Verschluesselung | undefined;
}

export interface Objekteintrag {
  name: string;
  /** Nur bei unverschlüsselten Objekten: Der Hash steht im Namen */
  sha256?: string;
  groesse: number;
  /** Aus `auflisten` auf Millisekunden, aus `nachsehen` auf Sekunden genau; ob sich ein Objekt geändert hat, sagt `etag` */
  geaendert: Date;
  etag: string;
}

export interface Objektspeicher extends Speicher {
  /** Name des Objekts zu einem Hash: ab/abcdef… oder, verschlüsselt, enc/<id>/ab/… */
  name(sha256: string): string;
  /**
   * Listet gestreamt die Objekte dieses Schemas auf: unverschlüsselt, oder verschlüsselt die des eigenen Schlüssels;
   * anderes im Bucket übergeht sie, auch die Objekte anderer Schlüssel
   */
  auflisten(): AsyncIterable<Objekteintrag>;
  /** Wie in `auflisten`, oder `undefined`, wenn es das Objekt nicht gibt; etwa um unter einer Sperre nachzusehen */
  nachsehen(name: string): Promise<Objekteintrag | undefined>;
  /** Das Objekt unter `name`, wie es liegt, geprüft wie in `laden`; siehe `AuflistbarerDateispeicher.rohLaden` */
  rohLaden(name: string): Promise<Buffer>;
  /** Legt ein Objekt Byte für Byte unter `name` ab; siehe `AuflistbarerDateispeicher.rohSpeichern` */
  rohSpeichern(name: string, roh: Uint8Array): Promise<string>;
  /** Entfernt ein Objekt unter seinem Namen, nur im eigenen Schema; ein fehlendes ist kein Fehler */
  objektEntfernen(name: string): Promise<void>;
  /**
   * Schreibt ein kleines Prüfobjekt (nur, wenn es fehlt, wo der Dienst `If-None-Match` beachtet) und liest es. Wirft mit
   * dem Grund, wenn der Dienst nicht erreichbar ist, der Bucket fehlt, die Zugangsdaten nicht stimmen oder ein Recht fehlt.
   */
  zugangPruefen(): Promise<void>;
  /** Versionierung des Buckets; „aus“ heißt nie eingeschaltet oder vom Dienst nicht unterstützt */
  versionierung(): Promise<"an" | "ausgesetzt" | "aus">;
  /**
   * Ob unverschlüsselte Objekte im Bucket liegen und unter welchen Schlüsseln (`id`) verschlüsselte, gleich mit welcher
   * Verschlüsselung dieser Speicher arbeitet; aus einer Liste der obersten Ebene und, gibt es `enc/`, einer darunter
   */
  inhalt(): Promise<{ unverschluesselt: boolean; verschluesselt: string[] }>;
}
