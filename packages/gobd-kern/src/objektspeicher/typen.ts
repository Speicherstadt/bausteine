import type { Speicher } from "../dateispeicher.ts";
import type { S3Ziel } from "./anfrage.ts";

/**
 * Verschlüsselung der Objekte, von der App gestellt (etwa mit `@speicherstadt/secrets`). Der Speicher ruft sie für
 * jedes Objekt auf und setzt `enc/` vor den Namen.
 */
export interface Verschluesselung {
  /**
   * Name zu einem Hash, der den Hash nicht verrät (etwa ein HMAC mit einem abgeleiteten Schlüssel): Teile aus A–Z, a–z,
   * 0–9, `-` und `_`, mit `/` getrennt
   */
  name(sha256: string): string;
  /** `name` ist der ganze Name im Bucket, mit `enc/`: Er gehört in die authentifizierten Daten */
  verschluesseln(klartext: Uint8Array, name: string): Uint8Array;
  /** Der Klartext, oder `undefined`, wenn sich das Objekt nicht öffnen lässt (verändert, verschoben, anderer Schlüssel) */
  entschluesseln(chiffrat: Uint8Array, name: string): Uint8Array | undefined;
}

export interface ObjektspeicherOptionen extends S3Ziel {
  /** Wort für eine Datei in Fehlermeldungen, etwa „Belegdatei“ */
  bezeichnung?: string;
  /** Ohne Angabe liegt jede Datei Byte für Byte im Bucket */
  verschluesselung?: Verschluesselung;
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
  /** Name des Objekts zu einem Hash: ab/abcdef… oder, verschlüsselt, enc/… */
  name(sha256: string): string;
  /** Listet gestreamt die Objekte dieses Schemas auf (unverschlüsselt oder verschlüsselt); anderes im Bucket übergeht sie */
  auflisten(): AsyncIterable<Objekteintrag>;
  /** Wie in `auflisten`, oder `undefined`, wenn es das Objekt nicht gibt; etwa um unter einer Sperre nachzusehen */
  nachsehen(name: string): Promise<Objekteintrag | undefined>;
  /** Entfernt ein Objekt unter seinem Namen, nur im eigenen Schema; ein fehlendes ist kein Fehler */
  objektEntfernen(name: string): Promise<void>;
  /**
   * Schreibt ein kleines Prüfobjekt (nur, wenn es fehlt, wo der Dienst `If-None-Match` beachtet) und liest es. Wirft mit
   * dem Grund, wenn der Dienst nicht erreichbar ist, der Bucket fehlt, die Zugangsdaten nicht stimmen oder ein Recht fehlt.
   */
  zugangPruefen(): Promise<void>;
  /** Versionierung des Buckets; „aus“ heißt nie eingeschaltet oder vom Dienst nicht unterstützt */
  versionierung(): Promise<"an" | "ausgesetzt" | "aus">;
  /** Ob unverschlüsselte und verschlüsselte Objekte im Bucket liegen, aus einer Liste der obersten Ebene */
  inhalt(): Promise<{ unverschluesselt: boolean; verschluesselt: boolean }>;
}
