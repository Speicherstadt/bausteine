import { rm } from "node:fs/promises";
import { ablage } from "./dateisystem/ablage.ts";
import { auflisten, inhalt, nachsehen } from "./dateisystem/auflisten.ts";
import { laden, pruefen, rohLaden, rohSpeichern, speichern } from "./dateisystem/dateien.ts";
import { pruefenAlleMit } from "./pruefen-alle.ts";
import type { Verschluesselung } from "./schema.ts";

export type { Verschluesselung } from "./schema.ts";
export { sha256Of } from "./sha256.ts";

export interface DateispeicherOptionen {
  /** Wurzel des Speichers; als Funktion, damit sie erst beim Zugriff gelesen wird (etwa aus der Umgebung) */
  verzeichnis: () => string;
  /** Wort für eine Datei in Fehlermeldungen, etwa „Belegdatei“ */
  bezeichnung?: string;
  /** Ohne Angabe liegt jede Datei Byte für Byte unter ihrem SHA-256; mit ihr verschlüsselt unter enc/<id>/ab/… */
  verschluesselung?: Verschluesselung | undefined;
}

export type Dateibefund = "fehlt" | "beschädigt" | "nicht lesbar";

export interface PruefenAlleOptionen {
  /**
   * Braucht noch jemand die fehlende Datei? Wer die Hashes vorher gelesen hat, kann einen Verweis sehen, der während des
   * Laufs samt Datei gelöscht wurde; der ist kein Befund. Ohne Angabe ist jede fehlende Datei ein Befund. Mit einem
   * falschen Schlüssel meldet sich eine fehlende als beschädigt; dann fragt `pruefenAlle` nicht.
   */
  nochGenutzt?: (sha256: string) => Promise<boolean>;
  /** So viele Befunde nennt das Ergebnis einzeln; gezählt werden alle. Ohne Angabe alle. */
  maxBefunde?: number;
}

export interface PruefenAlleErgebnis {
  dateien: number;
  befundAnzahl: number;
  /** In der Reihenfolge der Hashes; bei „nicht lesbar“ mit der Ursache, etwa EACCES */
  befunde: { sha256: string; befund: Dateibefund; ursache?: string }[];
}

/**
 * Ein Eintrag beim Auflisten: eine gespeicherte Datei oder ein Rest, den `speichern` nach einem Abbruch zwischen
 * Schreiben und Umbenennen hinterlassen hat. Eine verschlüsselte Datei steht unter ihrem Namen (`enc/<id>/ab/…`), denn
 * der Hash steht nicht darin; den Namen zu einem Hash nennt `name`. Der Name eines Rests ist unverschlüsselt
 * `<hash>.<12 hex>.tmp` (ohne Ordner), verschlüsselt `enc/<id>/ab/….<12 hex>.tmp`. Der Bucket hat eigene Einträge (`Objekteintrag` in
 * `./objektspeicher`).
 */
export type Speichereintrag =
  | { art: "datei"; sha256: string; groesse: number; geaendert: Date }
  | { art: "verschluesselt"; name: string; groesse: number; geaendert: Date }
  | { art: "rest"; name: string; groesse: number; geaendert: Date };

/**
 * Was jeder Speicher unter dem SHA-256 kann, ob im Dateisystem (`dateispeicher`) oder in S3 (`objektspeicher` aus
 * `@speicherstadt/gobd-kern/objektspeicher`).
 */
export interface Speicher {
  /**
   * Speichert die Datei und gibt ihren SHA-256 zurück. Liegt sie schon unbeschädigt, erneuert der Dateispeicher ihre
   * letzte Änderung (und wirft, wenn das nicht geht), der Objektspeicher lässt das Objekt unberührt.
   */
  speichern(bytes: Uint8Array): Promise<string>;
  /**
   * Liest die Datei und prüft ihren Hash; eine veränderte Datei wirft einen Fehler. Eine fehlende wirft einen Fehler mit
   * `code` „ENOENT“, auch in S3; liegen verschlüsselte Dateien nur unter anderen Schlüsseln, ist der Schlüssel falsch,
   * und sie wirft wie bei einer beschädigten.
   */
  laden(sha256: string): Promise<Buffer>;
  /**
   * Prüft die Datei gegen ihren Hash; unverschlüsselt gestreamt, verschlüsselt ganz im Speicher, denn sie geht nur ganz
   * auf. Mit einem falschen Schlüssel (verschlüsselte Dateien nur unter anderen Kennungen) ist eine fehlende Datei
   * „beschädigt“. Andere Lesefehler als eine fehlende Datei, etwa fehlende Rechte, wirft sie.
   */
  pruefen(sha256: string): Promise<"ok" | "fehlt" | "beschädigt">;
  /**
   * Prüft alle Dateien nacheinander wie `pruefen`, sodass der Lauf nur Zeit braucht, höchstens eine Datei im Speicher
   * hält und nicht parallel liest. Eine Datei, die sich nicht lesen lässt, ist ein Befund und hält den Lauf nicht an.
   */
  pruefenAlle(hashes: Iterable<string>, optionen?: PruefenAlleOptionen): Promise<PruefenAlleErgebnis>;
  entfernen(sha256: string): Promise<void>;
}

export interface Dateispeicher extends Speicher {
  /**
   * Pfad der Datei zu einem Hash: <verzeichnis>/ab/abcdef… oder, verschlüsselt, <verzeichnis>/enc/<id>/ab/…; dort liegt
   * dann das Chiffrat, den Inhalt liefert nur `laden`
   */
  pfad(sha256: string): string;
}

/**
 * Dateispeicher, der sich auflisten lässt. Eine eigene Schnittstelle, damit eine App, die `Dateispeicher` selbst umsetzt,
 * ohne Änderung weiter passt und das Auflisten ergänzt, wenn sie es braucht.
 */
export interface AuflistbarerDateispeicher extends Dateispeicher {
  /** Name der Datei zu einem Hash, relativ zum Verzeichnis und wie im Bucket: ab/abcdef… oder enc/<id>/ab/… */
  name(sha256: string): string;
  /**
   * Listet den Speicher gestreamt auf, in keiner festen Reihenfolge, nur das eigene Schema: die Ordner aus zwei
   * Hex-Zeichen, unverschlüsselt unter dem Verzeichnis, verschlüsselt unter enc/<id>/ des eigenen Schlüssels. Fremde
   * Einträge und Unbekanntes darunter (andere Namen, Verknüpfungen, die Dateien anderer Schlüssel) übergeht sie; was
   * während des Laufs verschwindet, fehlt in der Liste, ohne Fehler.
   */
  auflisten(): AsyncIterable<Speichereintrag>;
  /**
   * Der Eintrag unter einem Namen aus `name` oder `auflisten` (Datei oder Rest), wie dort, oder `undefined`, wenn dort
   * keine Datei liegt oder ein Ordner unter dem Verzeichnis eine Verknüpfung ist, auch eine, die zur Datei führt; etwa
   * um vor dem Entfernen unter einer Sperre nachzusehen, ob sich der Eintrag seit dem Auflisten geändert hat. Erneut
   * gespeichert hat eine Datei eine neue letzte Änderung. Ob sie noch gebraucht wird, sagt das nicht. Ein Name außerhalb
   * des Schemas wirft.
   */
  nachsehen(name: string): Promise<Speichereintrag | undefined>;
  /**
   * Entfernt eine Datei unter ihrem Namen aus `name` oder `auflisten`, nur im eigenen Schema; eine fehlende ist kein
   * Fehler. Verschlüsselt der Weg für eine Datei, deren Hash die App nicht kennt.
   */
  dateiEntfernen(name: string): Promise<void>;
  /**
   * Die Datei unter ihrem Namen aus `name` oder `auflisten` (kein Rest), nur im eigenen Schema, wie sie liegt
   * (verschlüsselt das Chiffrat), geprüft wie in `laden`: Eine fehlende wirft mit `code` „ENOENT“, mit einem falschen
   * Schlüssel wie eine beschädigte; eine, die sich nicht öffnen lässt oder deren Inhalt nicht zum Namen passt, ebenso.
   * Mit `rohSpeichern` zieht eine Datei unter demselben Schlüssel um, ohne neu verschlüsselt zu werden, auch zwischen
   * Dateisystem und Bucket.
   */
  rohLaden(name: string): Promise<Buffer>;
  /**
   * Legt die Bytes aus `rohLaden` Byte für Byte unter `name` ab, wie `speichern` atomar, und gibt den SHA-256 des Inhalts
   * zurück. Nur, wenn sie die Datei unter dem Namen sind: Sie lassen sich mit dem Schlüssel unter diesem Namen öffnen,
   * und ihr Inhalt hat genau diesen Namen; sonst wirft sie wie bei einer beschädigten und schreibt nichts. Von einer
   * unbeschädigten Datei unter dem Namen bleibt der Inhalt, nur ihre letzte Änderung wird jetzt, wie bei `speichern`.
   */
  rohSpeichern(name: string, roh: Uint8Array): Promise<string>;
  /**
   * Entfernt einen Rest aus `auflisten` unter seinem Namen; ein fehlender Rest ist kein Fehler. Ein junger Rest kann zu
   * einem laufenden `speichern` gehören, das dann fehlschlägt: Die App entfernt nur Reste, die älter als ihre Schonfrist
   * sind.
   */
  restEntfernen(name: string): Promise<void>;
  /**
   * Ob unverschlüsselte Dateien im Verzeichnis liegen und unter welchen Schlüsseln (`id`) verschlüsselte, gleich mit
   * welcher Verschlüsselung dieser Speicher arbeitet; Reste zählen mit, leere Ordner nicht
   */
  inhalt(): Promise<{ unverschluesselt: boolean; verschluesselt: string[] }>;
}

/**
 * Dateien liegen unveränderlich unter ihrem SHA-256, verschlüsselt unter einem Namen, der ihn nicht verrät. Gleicher
 * Inhalt ergibt dieselbe Datei, eine Änderung fällt beim Lesen auf, und der Hash im Export belegt den Inhalt.
 */
export function dateispeicher(optionen: DateispeicherOptionen): AuflistbarerDateispeicher {
  const a = ablage(optionen);
  const pruefenEine = (sha256: string) => pruefen(a, sha256);
  return {
    name: a.name,
    pfad: (sha256) => a.pfad(a.name(sha256)),
    speichern: (bytes) => speichern(a, bytes),
    laden: (sha256) => laden(a, sha256),
    pruefen: pruefenEine,
    pruefenAlle: pruefenAlleMit(pruefenEine),
    entfernen: async (sha256) => rm(a.pfad(a.name(sha256)), { force: true }),
    dateiEntfernen: async (name) => rm(a.dateiPfad(name), { force: true }),
    rohLaden: (name) => rohLaden(a, name),
    rohSpeichern: (name, roh) => rohSpeichern(a, name, roh),
    restEntfernen: async (name) => rm(a.restPfad(name), { force: true }),
    auflisten: () => auflisten(a),
    nachsehen: (name) => nachsehen(a, name),
    inhalt: () => inhalt(a),
  };
}
