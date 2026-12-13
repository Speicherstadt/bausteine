import { createHash, randomBytes } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { lstat, mkdir, open, opendir, readFile, rename, rm } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

const HASH = /^[0-9a-f]{64}$/;
const ORDNER = /^[0-9a-f]{2}$/;
/** Name der temporären Datei aus `speichern`: Hash, sechs Zufallsbytes als Hex, `.tmp` */
const REST = /^[0-9a-f]{64}\.[0-9a-f]{12}\.tmp$/;
/** Dateien: Besitzer schreibt, die Gruppe liest (etwa ein Backup), andere nichts */
const DATEI_RECHTE = 0o640;
/**
 * Ordner, die `speichern` anlegt: für dieselben offen wie die Dateien, schreiben darf nur der Besitzer. Wer in einen
 * Ordner schreiben darf, löscht oder ersetzt die Dateien darin, gleich welche Rechte sie haben.
 */
const ORDNER_RECHTE = 0o750;

export function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface DateispeicherOptionen {
  /** Wurzel des Speichers; als Funktion, damit sie erst beim Zugriff gelesen wird (etwa aus der Umgebung) */
  verzeichnis: () => string;
  /** Wort für eine Datei in Fehlermeldungen, etwa „Belegdatei“ */
  bezeichnung?: string;
}

export type Dateibefund = "fehlt" | "beschädigt" | "nicht lesbar";

export interface PruefenAlleOptionen {
  /**
   * Braucht noch jemand die fehlende Datei? Wer die Hashes vorher gelesen hat, kann einen Verweis sehen, der während des
   * Laufs samt Datei gelöscht wurde; der ist kein Befund. Ohne Angabe ist jede fehlende Datei ein Befund.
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
 * Schreiben und Umbenennen hinterlassen hat. Kein Pfad, damit auch ein Speicher ohne Dateisystem (S3) ihn liefern kann.
 */
export type Speichereintrag =
  | { art: "datei"; sha256: string; groesse: number; geaendert: Date }
  | { art: "rest"; name: string; groesse: number; geaendert: Date };

export interface Dateispeicher {
  /** Pfad der Datei zu einem Hash: <verzeichnis>/ab/abcdef… */
  pfad(sha256: string): string;
  /** Speichert die Datei und gibt ihren SHA-256 zurück */
  speichern(bytes: Uint8Array): Promise<string>;
  /** Liest die Datei und prüft ihren Hash; eine veränderte Datei wirft einen Fehler */
  laden(sha256: string): Promise<Buffer>;
  /**
   * Prüft die Datei gegen ihren Hash, ohne sie ganz in den Speicher zu laden. Andere Lesefehler als eine fehlende Datei,
   * etwa fehlende Rechte, wirft sie.
   */
  pruefen(sha256: string): Promise<"ok" | "fehlt" | "beschädigt">;
  /**
   * Prüft alle Dateien nacheinander und gestreamt, sodass der Lauf nur Zeit braucht, aber keinen Speicher und keine
   * parallelen Lesezugriffe. Eine Datei, die sich nicht lesen lässt, ist ein Befund und hält den Lauf nicht an.
   */
  pruefenAlle(hashes: Iterable<string>, optionen?: PruefenAlleOptionen): Promise<PruefenAlleErgebnis>;
  entfernen(sha256: string): Promise<void>;
}

/**
 * Dateispeicher, der sich auflisten lässt. Eine eigene Schnittstelle, damit eine App, die `Dateispeicher` selbst umsetzt
 * (etwa für S3), ohne Änderung weiter passt und das Auflisten ergänzt, wenn sie es braucht.
 */
export interface AuflistbarerDateispeicher extends Dateispeicher {
  /**
   * Listet den Speicher gestreamt auf, in keiner festen Reihenfolge. Fremde Einträge in der Wurzel und Unbekanntes in
   * den Ordnern der Hashes (Unterordner, Verknüpfungen, andere Namen) übergeht sie; was während des Laufs verschwindet,
   * fehlt in der Liste, ohne Fehler.
   */
  auflisten(): AsyncIterable<Speichereintrag>;
  /**
   * Entfernt einen Rest aus `auflisten` unter seinem Namen; ein fehlender Rest ist kein Fehler. Ein junger Rest kann zu
   * einem laufenden `speichern` gehören, das dann fehlschlägt: Die App entfernt nur Reste, die älter als ihre Schonfrist
   * sind.
   */
  restEntfernen(name: string): Promise<void>;
}

/**
 * Dateien liegen unveränderlich unter ihrem SHA-256. Gleicher Inhalt ergibt dieselbe Datei, eine Änderung fällt beim
 * Lesen auf, und der Hash im Export belegt den Inhalt.
 */
export function dateispeicher({ verzeichnis, bezeichnung = "Datei" }: DateispeicherOptionen): AuflistbarerDateispeicher {
  function pfad(sha256: string): string {
    if (!HASH.test(sha256)) throw new Error("Ungültiger Hash");
    return join(resolve(verzeichnis()), sha256.slice(0, 2), sha256);
  }

  /**
   * Schreibt die Datei, falls sie noch nicht (unbeschädigt) liegt; atomar über eine temporäre Datei,
   * mit fsync, damit nach einem Absturz keine leere Datei unter dem Hash liegt.
   */
  async function speichern(bytes: Uint8Array): Promise<string> {
    const sha256 = sha256Of(bytes);
    const target = pfad(sha256);
    const intact = await readFile(target).then(
      (existing) => sha256Of(existing) === sha256,
      () => false,
    );
    if (!intact) {
      const dir = dirname(target);
      // Die Rechte gelten für jeden Ordner, der hier entsteht, auch die Wurzel; ein vorhandener behält seine
      await mkdir(dir, { recursive: true, mode: ORDNER_RECHTE });
      const tmp = `${target}.${randomBytes(6).toString("hex")}.tmp`;
      const file = await open(tmp, "w", DATEI_RECHTE);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(tmp, target);
      // fsync auf einen Ordner lehnt Windows ab (EPERM); dort entfällt dieser Schritt (nur für die Entwicklung unter Windows)
      if (process.platform === "win32") return sha256;
      const folder = await open(dir, "r");
      try {
        await folder.sync();
      } finally {
        await folder.close();
      }
    }
    return sha256;
  }

  async function laden(sha256: string): Promise<Buffer> {
    const bytes = await readFile(pfad(sha256));
    if (sha256Of(bytes) !== sha256) throw new Error(`${bezeichnung} ${sha256} ist beschädigt`);
    return bytes;
  }

  async function pruefen(sha256: string): Promise<"ok" | "fehlt" | "beschädigt"> {
    const hash = createHash("sha256");
    try {
      for await (const chunk of createReadStream(pfad(sha256))) hash.update(chunk as Buffer);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return "fehlt";
      throw error;
    }
    return hash.digest("hex") === sha256 ? "ok" : "beschädigt";
  }

  async function befundZu(sha256: string, nochGenutzt?: PruefenAlleOptionen["nochGenutzt"]) {
    let ergebnis: Awaited<ReturnType<typeof pruefen>>;
    try {
      ergebnis = await pruefen(sha256);
    } catch (error) {
      return { befund: "nicht lesbar" as const, ursache: (error as NodeJS.ErrnoException).code ?? String(error) };
    }
    if (ergebnis === "ok") return null;
    if (ergebnis === "fehlt" && nochGenutzt && !(await nochGenutzt(sha256))) return null;
    return { befund: ergebnis };
  }

  async function pruefenAlle(hashes: Iterable<string>, { nochGenutzt, maxBefunde = Number.POSITIVE_INFINITY }: PruefenAlleOptionen = {}) {
    const ergebnis: PruefenAlleErgebnis = { dateien: 0, befundAnzahl: 0, befunde: [] };
    for (const sha256 of hashes) {
      ergebnis.dateien++;
      const befund = await befundZu(sha256, nochGenutzt);
      if (!befund) continue;
      ergebnis.befundAnzahl++;
      if (ergebnis.befunde.length < maxBefunde) ergebnis.befunde.push({ sha256, ...befund });
    }
    return ergebnis;
  }

  async function entfernen(sha256: string): Promise<void> {
    await rm(pfad(sha256), { force: true });
  }

  /** Pfad eines Rests; nur genau der Name, den `speichern` erzeugt, damit kein Pfad aus dem Speicher führt */
  function restPfad(name: string): string {
    if (!REST.test(name)) throw new Error("Ungültiger Name eines Rests");
    return join(resolve(verzeichnis()), name.slice(0, 2), name);
  }

  async function restEntfernen(name: string): Promise<void> {
    await rm(restPfad(name), { force: true });
  }

  async function* auflisten(): AsyncGenerator<Speichereintrag> {
    const wurzel = resolve(verzeichnis());
    for await (const ordner of eintraege(wurzel)) {
      if (!ordner.isDirectory() || !ORDNER.test(ordner.name)) continue;
      for await (const datei of eintraege(join(wurzel, ordner.name))) {
        if (!datei.name.startsWith(ordner.name)) continue;
        const art = HASH.test(datei.name) ? "datei" : REST.test(datei.name) ? "rest" : null;
        if (!art) continue;
        const info = await lstat(join(wurzel, ordner.name, datei.name)).catch(ohneFehlend);
        if (!info?.isFile()) continue;
        const angaben = { groesse: info.size, geaendert: info.mtime };
        yield art === "datei" ? { art, sha256: datei.name, ...angaben } : { art, name: datei.name, ...angaben };
      }
    }
  }

  return { pfad, speichern, laden, pruefen, pruefenAlle, entfernen, auflisten, restEntfernen };
}

/** Einträge eines Ordners, einzeln gelesen; ein Ordner, den es (nicht mehr) gibt, ist leer */
async function* eintraege(ordner: string): AsyncGenerator<Dirent> {
  const offen = await opendir(ordner).catch(ohneFehlend);
  if (offen) yield* offen;
}

function ohneFehlend(error: unknown): null {
  if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  throw error;
}
