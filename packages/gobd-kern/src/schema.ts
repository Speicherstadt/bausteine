import { sha256Of } from "./sha256.ts";

/*
 * Namen der Dateien, gleich im Dateisystem (relativ zum Verzeichnis) und im Bucket: unverschlüsselt `ab/abcdef…`,
 * verschlüsselt `enc/<id>/ab/abcdef…` mit dem Namen aus `name`, beide in Ordnern aus ihren ersten zwei Zeichen. Eine
 * Datei lässt sich so zwischen beiden kopieren, ohne sie zu öffnen; verschlüsselt steht der Name in den
 * authentifizierten Daten und passt nur unter ihm.
 */

/**
 * Verschlüsselung der Dateien, von der App gestellt (etwa mit `@speicherstadt/secrets`). Der Speicher ruft sie für jede
 * Datei auf.
 */
export interface Verschluesselung {
  /**
   * Kennung des Schlüssels aus a–z, 0–9, `-` und `_`, je Schlüssel eine andere, etwa die Schlüssel-ID aus
   * `@speicherstadt/secrets`. Die Dateien eines Schlüssels liegen unter `enc/<id>/`, getrennt von denen jedes anderen;
   * nur Kleinbuchstaben, damit ein Dateisystem, das die Schreibung nicht unterscheidet, keine zwei Kennungen zusammenlegt.
   */
  id: string;
  /**
   * Name zu einem Hash, der den Hash nicht verrät: 64 Hex-Zeichen in Kleinbuchstaben, etwa ein HMAC-SHA256 mit einem
   * abgeleiteten Schlüssel
   */
  name(sha256: string): string;
  /** `name` ist der ganze Name, `enc/<id>/ab/abcdef…`: Er gehört in die authentifizierten Daten */
  verschluesseln(klartext: Uint8Array, name: string): Uint8Array;
  /** Der Klartext, oder `undefined`, wenn sich die Datei nicht öffnen lässt (verändert, verschoben, anderer Schlüssel) */
  entschluesseln(chiffrat: Uint8Array, name: string): Uint8Array | undefined;
}

/** Alle verschlüsselten Dateien liegen unter diesem Präfix; daran sieht `inhalt`, was im Speicher liegt */
export const VERSCHLUESSELT = "enc/";
/** Ohne `.`, damit keine Kennung `..` ist */
export const KENNUNG = /^[a-z0-9_-]+$/;
/**
 * Name aus `name`: in der Form eines Hashes; so erreichen Liste und Entfernen auch dann nur solche Namen, wenn jemand
 * einen Ordner gegen eine Verknüpfung nach außen tauscht.
 */
const INNEN = /^[0-9a-f]{64}$/;
/** Unverschlüsselt liegt eine Datei unter ab/abcdef…, verschlüsselt ebenso unter enc/<id>/ */
export const KLAR = /^([0-9a-f]{2})\/\1[0-9a-f]{62}$/;
const HASH = /^[0-9a-f]{64}$/;

/** Die Kennung des Schlüssels, geprüft: Sie wird Teil von Pfaden und Namen */
export function kennung(verschluesselung: Verschluesselung): string {
  if (!KENNUNG.test(verschluesselung.id)) throw new Error("Ungültige Kennung des Schlüssels aus der Verschlüsselung");
  return verschluesselung.id;
}

/** Name der Datei zu einem Hash: ab/abcdef… oder, verschlüsselt, enc/<id>/ab/abcdef… mit dem Namen aus `name` */
export function dateiname(sha256: string, verschluesselung?: Verschluesselung): string {
  if (!HASH.test(sha256)) throw new Error("Ungültiger Hash");
  if (!verschluesselung) return `${sha256.slice(0, 2)}/${sha256}`;
  const id = kennung(verschluesselung);
  const innen = verschluesselung.name(sha256);
  if (!INNEN.test(innen)) throw new Error("Ungültiger Name aus der Verschlüsselung");
  return `${VERSCHLUESSELT}${id}/${innen.slice(0, 2)}/${innen}`;
}

/** Ob ein Name zum Schema gehört: unverschlüsselt ab/abcdef…, verschlüsselt enc/<id>/ab/abcdef… nur dieses Schlüssels */
export function imSchema(name: string, verschluesselung?: Verschluesselung): boolean {
  if (!verschluesselung) return KLAR.test(name);
  const praefix = `${VERSCHLUESSELT}${verschluesselung.id}/`;
  return KENNUNG.test(verschluesselung.id) && name.startsWith(praefix) && KLAR.test(name.slice(praefix.length));
}

/**
 * Der SHA-256 des Inhalts, wenn `roh` die Datei unter `name` ist, wie sie liegt: Sie lässt sich mit dem Schlüssel unter
 * diesem Namen öffnen, und ihr Inhalt hat genau diesen Namen. Sonst `undefined`.
 */
export function hashUnter(name: string, roh: Uint8Array, verschluesselung?: Verschluesselung): string | undefined {
  const bytes = verschluesselung ? verschluesselung.entschluesseln(roh, name) : roh;
  if (!bytes) return undefined;
  const sha256 = sha256Of(bytes);
  return dateiname(sha256, verschluesselung) === name ? sha256 : undefined;
}
