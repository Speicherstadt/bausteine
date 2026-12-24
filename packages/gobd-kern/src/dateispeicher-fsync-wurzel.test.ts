import type * as fs from "node:fs/promises";
import { chmod, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dateispeicher, sha256Of } from "./dateispeicher.ts";

// Die Ordner über der Wurzel: Entsteht dort ein Eintrag, übersteht er einen Absturz erst mit fsync auf den Ordner, in
// dem er steht (fsync(2), DESCRIPTION). `mkdir` meldet neue Ordner nur dem Aufruf, der sie anlegt. Datei und Ordner bis
// zur Wurzel prüft dateispeicher-fsync.test.ts.

/** Ordner, auf die `speichern` fsync aufgerufen hat */
const gesichert: string[] = [];
/**
 * Eingriff in das fsync des Ordners `ordner`: anhalten, bis `weiter` erfüllt ist, oder mit `fehler` scheitern; oder in
 * das Öffnen von `oeffnen`: mit `fehler` scheitern
 */
const eingriff: { ordner?: string; oeffnen?: string; erreicht?: () => void; weiter?: Promise<void>; fehler?: Error } = {};

vi.mock("node:fs/promises", async (original) => {
  const echt = await original<typeof fs>();
  const open: typeof echt.open = async (pfad, ...rest) => {
    if (String(pfad) === eingriff.oeffnen && eingriff.fehler) throw eingriff.fehler;
    const handle = await echt.open(pfad, ...rest);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if (String(pfad) === eingriff.ordner) {
        if (eingriff.fehler) throw eingriff.fehler;
        eingriff.erreicht?.();
        await eingriff.weiter;
      }
      if ((await handle.stat()).isDirectory()) gesichert.push(String(pfad));
      return sync();
    };
    return handle;
  };
  return { ...echt, open };
});

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gobd-kern-"));
  gesichert.length = 0;
});
afterEach(async () => {
  for (const feld of Object.keys(eingriff)) delete eingriff[feld as keyof typeof eingriff];
  await chmod(join(dir, "ablage"), 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const inhalt = new TextEncoder().encode("Rechnung 2026-001 über 119,00 €");
const anderer = new TextEncoder().encode("Rechnung 2026-002 über 238,00 €");
const fehlerMit = (code: string) => Object.assign(new Error(`${code}: eingespielter Fehler`), { code });

/** Hält das fsync auf `eingriff.ordner` an: `erreicht` erfüllt sich dort, `freigeben` lässt es weiterlaufen */
function anhalten() {
  const freigabe = { geben: () => {} };
  eingriff.weiter = new Promise<void>((weiter) => {
    freigabe.geben = weiter;
  });
  const erreicht = new Promise<void>((r) => {
    eingriff.erreicht = r;
  });
  return { erreicht, freigeben: () => freigabe.geben() };
}

/** Speichert einmal und löscht dann `daten` samt Wurzel `daten/archiv`, wie von außen im laufenden Prozess */
async function wurzelVerschwunden() {
  const speicher = dateispeicher({ verzeichnis: () => join(dir, "daten", "archiv") });
  await speicher.speichern(inhalt);
  await rm(join(dir, "daten"), { recursive: true });
  gesichert.length = 0;
  return speicher;
}

describe.skipIf(process.platform === "win32")("dateispeicher, fsync über der Wurzel nach einem abgebrochenen Lauf", () => {
  it("bricht der erste Lauf zwischen mkdir der Wurzel und dem fsync darüber ab, sichert der nächste die Ordner über ihr", async () => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    eingriff.ordner = dir;
    eingriff.fehler = fehlerMit("EIO");
    await expect(speicher.speichern(inhalt)).rejects.toMatchObject({ code: "EIO" });
    delete eingriff.fehler;
    gesichert.length = 0;
    await speicher.speichern(inhalt);
    expect(gesichert).toEqual(expect.arrayContaining([join(dir, "daten"), dir]));
  });

  // EMFILE: zu viele offene Dateien, vorübergehend
  it.each([
    ["fsync", "EIO"],
    ["Öffnen", "EMFILE"],
  ])("scheitert über der neu angelegten Wurzel das %s eines Ordners (%s), sichert der nächste Aufruf die Ordner über ihr", async (wo, code) => {
    const speicher = await wurzelVerschwunden();
    if (wo === "fsync") eingriff.ordner = dir;
    else eingriff.oeffnen = dir;
    eingriff.fehler = fehlerMit(code);
    await expect(speicher.speichern(inhalt)).rejects.toMatchObject({ code });
    delete eingriff.fehler;
    gesichert.length = 0;
    await speicher.speichern(inhalt);
    // Der gescheiterte Aufruf hat `daten` in `dir` und `archiv` in `daten` eingetragen
    expect(gesichert).toEqual(expect.arrayContaining([join(dir, "daten"), dir]));
  });
});

describe.skipIf(process.platform === "win32")("dateispeicher, Wurzel im laufenden Prozess neu angelegt", () => {
  // Wie unter #102: Jeder Lauf sichert die Ordner, in denen sein `mkdir` einen Eintrag anlegt
  it("legt ein späteres speichern die Wurzel und den Ordner über ihr neu an, sichert es die Ordner über der Wurzel", async () => {
    const speicher = await wurzelVerschwunden();
    await speicher.speichern(inhalt);
    expect(gesichert).toEqual(expect.arrayContaining([join(dir, "daten"), dir]));
  });

  it("wer speichert, während ein späterer Lauf die neu angelegte Wurzel sichert, kehrt erst danach zurück", async () => {
    const speicher = await wurzelVerschwunden();
    const { erreicht, freigeben } = anhalten();
    eingriff.ordner = dir;
    const erster = speicher.speichern(inhalt);
    // Der erste hat die Wurzel neu angelegt und steht vor dem fsync auf `dir`, in dem `daten` neu eingetragen ist
    await erreicht;
    const zweiter = speicher.speichern(anderer).then(() => "zurück");
    const nach100ms = await Promise.race([zweiter, new Promise((r) => setTimeout(() => r("wartet"), 100))]);
    freigeben();
    await Promise.all([erster, zweiter]);
    expect(nach100ms).toBe("wartet");
  });
});

// Was über der Wurzel ein Lauf sichert, sichern gleichzeitige Aufrufe nicht noch einmal: Sie warten auf ihn
describe.skipIf(process.platform === "win32")("dateispeicher, Kosten über der Wurzel", () => {
  it("gleichzeitige Aufrufe sichern jeden Ordner über der Wurzel nur einmal", async () => {
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "daten", "archiv") });
    await Promise.all([speicher.speichern(inhalt), speicher.speichern(anderer)]);
    expect(gesichert.filter((ordner) => ordner === dir)).toHaveLength(1);
  });
});

describe.skipIf(process.platform === "win32")("dateispeicher, Fehler über und in der Wurzel", () => {
  it.each(["EINVAL", "EBADF"])("kennt ein Ordner über der Wurzel keinen fsync (%s), speichert es ohne ihn", async (code) => {
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "archiv") });
    eingriff.ordner = dir;
    eingriff.fehler = fehlerMit(code);
    const hash = await speicher.speichern(inhalt);
    expect(await readFile(speicher.pfad(hash))).toEqual(Buffer.from(inhalt));
  });

  // Über der Wurzel geht es ohne den Ordner weiter (Test unten, ohne root)
  it("darf die App einen Ordner in der Wurzel nicht lesen (EACCES), scheitert speichern", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    eingriff.oeffnen = dirname(speicher.pfad(sha256Of(inhalt)));
    eingriff.fehler = fehlerMit("EACCES");
    await expect(speicher.speichern(inhalt)).rejects.toMatchObject({ code: "EACCES" });
  });
});

// Als root gelten die Rechte nicht
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("dateispeicher, Ordner über der Wurzel ohne Leserecht", () => {
  it("speichert in eine neue Wurzel unter einem Ordner, in den es schreiben, den es aber nicht lesen darf", async () => {
    // Schreiben und Betreten (0300) reicht für mkdir; fsync braucht den Ordner zum Lesen geöffnet
    await mkdir(join(dir, "ablage"), { mode: 0o300 });
    await chmod(join(dir, "ablage"), 0o300);
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "ablage", "archiv") });
    const hash = await speicher.speichern(inhalt);
    expect(await readFile(speicher.pfad(hash))).toEqual(Buffer.from(inhalt));
  });
});
