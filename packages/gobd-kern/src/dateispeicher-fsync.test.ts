import type * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type AuflistbarerDateispeicher, type Dateispeicher, dateispeicher, sha256Of } from "./dateispeicher.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

/** Ordner, auf die `speichern` fsync aufgerufen hat */
const gesichert: string[] = [];
/** Dateien, auf die `speichern` fsync aufgerufen hat, temporäre eingeschlossen */
const dateienGesichert: string[] = [];
/**
 * Eingriff in das fsync der temporären Datei zu `ziel`, in das des Ordners `ordner` oder in das der Datei `datei`:
 * anhalten, bis `weiter` erfüllt ist, oder mit `fehler` scheitern
 */
const eingriff: { ziel?: string; ordner?: string; datei?: string; erreicht?: () => void; weiter?: Promise<void>; fehler?: Error } = {};

vi.mock("node:fs/promises", async (original) => {
  const echt = await original<typeof fs>();
  const open: typeof echt.open = async (pfad, ...rest) => {
    const handle = await echt.open(pfad, ...rest);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      const temporaer = eingriff.ziel !== undefined && String(pfad).startsWith(`${eingriff.ziel}.`);
      if (String(pfad) === eingriff.ordner || String(pfad) === eingriff.datei || temporaer) {
        if (eingriff.fehler) throw eingriff.fehler;
        eingriff.erreicht?.();
        await eingriff.weiter;
      }
      ((await handle.stat()).isDirectory() ? gesichert : dateienGesichert).push(String(pfad));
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
  dateienGesichert.length = 0;
});
afterEach(async () => {
  for (const feld of Object.keys(eingriff)) delete eingriff[feld as keyof typeof eingriff];
  await chmod(join(dir, "ablage"), 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const inhalt = new TextEncoder().encode("Rechnung 2026-001 über 119,00 €");
const kandidaten = Array.from({ length: 2000 }, (_, i) => new TextEncoder().encode(`Rechnung 2026-${i} über 119,00 €`));
const ordnerVon = (speicher: Dateispeicher, bytes: Uint8Array) => dirname(speicher.pfad(sha256Of(bytes)));
/** Jeder Ordner über `ordner` bis zur Wurzel des Dateisystems */
const darueber = (ordner: string): string[] => (ordner === parse(ordner).root ? [] : [dirname(ordner), ...darueber(dirname(ordner))]);
const fehlerMit = (code: string) => Object.assign(new Error(`${code}: Fehler beim fsync`), { code });

/** Zwei Inhalte, deren Dateien im selben oder in verschiedenen Ordnern `ab/` liegen */
function paar(speicher: Dateispeicher, selberOrdner: boolean): [Uint8Array, Uint8Array] {
  const [a] = kandidaten as [Uint8Array];
  const b = kandidaten.slice(1).find((k) => (ordnerVon(speicher, k) === ordnerVon(speicher, a)) === selberOrdner);
  if (!b) throw new Error("kein passender Inhalt");
  return [a, b];
}

/** Hält das fsync an, auf das `eingriff` zielt: `erreicht` erfüllt sich dort, `freigeben` lässt es weiterlaufen */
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

/**
 * Der erste Aufruf legt die Ordner an und steht dann vor dem fsync seiner Datei; der zweite läuft in der Zeit ganz durch.
 * Gibt zurück, welche Ordner gesichert waren, als der zweite zurückkehrte.
 */
async function zweiGleichzeitig(speicher: Dateispeicher, a: Uint8Array, b: Uint8Array): Promise<string[]> {
  const { erreicht, freigeben } = anhalten();
  eingriff.ziel = speicher.pfad(sha256Of(a));
  const erster = speicher.speichern(a);
  await erreicht;
  await speicher.speichern(b);
  const beimZweiten = [...gesichert];
  freigeben();
  await erster;
  return beimZweiten;
}

// Ein neuer Eintrag in einem Ordner überlebt einen Absturz erst mit fsync auf diesen Ordner (fsync(2), DESCRIPTION).
describe.skipIf(process.platform === "win32")("dateispeicher, fsync auf die Ordner", () => {
  it("sichert jeden Ordner, den speichern anlegt, und beim ersten Aufruf alle über der Wurzel", async () => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    const hash = await speicher.speichern(inhalt);
    const ordner = dirname(speicher.pfad(hash));
    expect([...gesichert].sort()).toEqual([wurzel, ordner, ...darueber(wurzel)].sort());
  });

  it("verschlüsselt ebenso bis über enc und den Ordner des Schlüssels, beim ersten Aufruf auch über der Wurzel", async () => {
    const wurzel = join(dir, "archiv");
    await mkdir(wurzel);
    const speicher = dateispeicher({ verzeichnis: () => wurzel, verschluesselung: testVerschluesselung() });
    const hash = await speicher.speichern(inhalt);
    const ordner = dirname(speicher.pfad(hash));
    expect([...gesichert].sort()).toEqual([wurzel, join(wurzel, "enc"), join(wurzel, "enc", "t1"), ordner, ...darueber(wurzel)].sort());
  });

  it("sichert ohne neuen Ordner die Ordner bis zur Wurzel, nicht darüber", async () => {
    const wurzel = join(dir, "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    const hash = await speicher.speichern(inhalt);
    await rm(speicher.pfad(hash));
    gesichert.length = 0;
    await speicher.speichern(inhalt);
    expect([...gesichert].sort()).toEqual([wurzel, dirname(speicher.pfad(hash))].sort());
  });
});

// Kehrt `speichern` zurück, ist jeder neue Eintrag auf dem Weg zur Datei gesichert, gleich welcher Aufruf ihn anlegte.
describe.skipIf(process.platform === "win32")("dateispeicher, fsync bei gleichzeitigem Speichern in neue Ordner", () => {
  it("zwei Dateien in denselben neuen Ordner ab/: der zweite Aufruf sichert auch dessen Eintrag in der Wurzel", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const [a, b] = paar(speicher, true);
    const beimZweiten = await zweiGleichzeitig(speicher, a, b);
    expect(beimZweiten).toEqual(expect.arrayContaining([ordnerVon(speicher, b), dir]));
  });

  it("verschlüsselt, erster Schlüssel: der zweite Aufruf sichert auch enc/<id> und enc, die der erste gerade angelegt hat", async () => {
    const wurzel = join(dir, "archiv");
    await mkdir(wurzel);
    const speicher = dateispeicher({ verzeichnis: () => wurzel, verschluesselung: testVerschluesselung(Buffer.alloc(32, 7)) });
    const [a, b] = paar(speicher, false);
    const beimZweiten = await zweiGleichzeitig(speicher, a, b);
    expect(beimZweiten).toEqual(expect.arrayContaining([ordnerVon(speicher, b), join(wurzel, "enc", "t1"), join(wurzel, "enc"), wurzel]));
  });

  it("erster Start: der zweite Aufruf sichert auch die neue Wurzel und die neuen Ordner darüber", async () => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    const [a, b] = paar(speicher, false);
    const beimZweiten = await zweiGleichzeitig(speicher, a, b);
    expect(beimZweiten).toEqual(expect.arrayContaining([ordnerVon(speicher, b), wurzel, join(dir, "daten"), dir]));
  });

  it("erster Start: wer speichert, während die Ordner über der neuen Wurzel gesichert werden, kehrt erst danach zurück", async () => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    const [a, b] = paar(speicher, false);
    const { erreicht, freigeben } = anhalten();
    eingriff.ordner = dir;
    const erster = speicher.speichern(a);
    await erreicht;
    const zweiter = speicher.speichern(b).then(() => [...gesichert]);
    // Ohne zu warten wäre der zweite Aufruf in der Zeit durch, ohne dass `dir` gesichert ist
    await new Promise((r) => setTimeout(r, 100));
    freigeben();
    expect(await zweiter).toContain(dir);
    await erster;
  });

  it("nach einem abgebrochenen Speichern sind die Ordner gesichert, die der abgebrochene Aufruf angelegt hat", async () => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    eingriff.ziel = speicher.pfad(sha256Of(inhalt));
    eingriff.fehler = fehlerMit("ENOSPC");
    await expect(speicher.speichern(inhalt)).rejects.toMatchObject({ code: "ENOSPC" });
    delete eingriff.ziel;
    await speicher.speichern(inhalt);
    expect(gesichert).toEqual(expect.arrayContaining([ordnerVon(speicher, inhalt), wurzel, join(dir, "daten"), dir]));
  });
});

const aufrufe = {
  speichern: (speicher: Dateispeicher) => speicher.speichern(inhalt),
  rohSpeichern: async (speicher: AuflistbarerDateispeicher) => {
    const name = speicher.name(sha256Of(inhalt));
    return speicher.rohSpeichern(name, await speicher.rohLaden(name));
  },
};

/** Legt die Datei zu `inhalt` mit `roh` ab wie ein Aufruf, der nach dem Umbenennen abbrach: Datei und Ordner liegen, nichts ist gesichert */
async function liegtUngesichert(speicher: Dateispeicher, roh: Uint8Array): Promise<string> {
  const ziel = speicher.pfad(sha256Of(inhalt));
  await mkdir(dirname(ziel), { recursive: true });
  await writeFile(ziel, roh);
  return ziel;
}

// Eine Datei, die schon liegt, ist damit nicht sicher: Ein Aufruf kann nach dem Umbenennen vor seinem fsync abgebrochen
// sein oder noch laufen, oder sie kam von außen. `haben dateien-umstellen` löscht nach `speichern` die alte Fassung.
describe.skipIf(process.platform === "win32")("dateispeicher, fsync auf eine schon liegende Datei", () => {
  it.each(Object.entries(aufrufe))(
    "liegt die Datei schon, ohne gesichert zu sein, sichert %s sie, jeden Ordner bis zur Wurzel und beim ersten Aufruf die darüber",
    async (_, aufruf) => {
      const wurzel = join(dir, "archiv");
      const speicher = dateispeicher({ verzeichnis: () => wurzel });
      const ziel = await liegtUngesichert(speicher, inhalt);
      await aufruf(speicher);
      expect([...gesichert].sort()).toEqual([wurzel, dirname(ziel), ...darueber(wurzel)].sort());
      expect(dateienGesichert).toEqual([ziel]);
    },
  );

  it.each(Object.entries(aufrufe))("verschlüsselt ebenso: %s sichert die Datei und jeden Ordner bis zur Wurzel, auch enc und enc/<id>", async (_, aufruf) => {
    const wurzel = join(dir, "archiv");
    const verschluesselung = testVerschluesselung(Buffer.alloc(32, 7));
    const speicher = dateispeicher({ verzeichnis: () => wurzel, verschluesselung });
    const ziel = await liegtUngesichert(speicher, verschluesselung.verschluesseln(inhalt, speicher.name(sha256Of(inhalt))));
    await aufruf(speicher);
    expect([...gesichert].sort()).toEqual([wurzel, join(wurzel, "enc"), join(wurzel, "enc", "t1"), dirname(ziel), ...darueber(wurzel)].sort());
    expect(dateienGesichert).toEqual([ziel]);
  });

  it("von zwei gleichzeitigen Aufrufen mit demselben Inhalt kehrt der zweite erst nach einem fsync auf den Ordner zurück", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const { erreicht, freigeben } = anhalten();
    eingriff.ordner = ordnerVon(speicher, inhalt);
    const erster = speicher.speichern(inhalt);
    // Der erste hat umbenannt und steht vor dem fsync auf den Ordner; der zweite findet die Datei unbeschädigt
    await erreicht;
    const zweiter = speicher.speichern(inhalt).then(() => "zurück");
    const nach100ms = await Promise.race([zweiter, new Promise((r) => setTimeout(() => r("wartet"), 100))]);
    freigeben();
    await Promise.all([erster, zweiter]);
    expect(nach100ms).toBe("wartet");
  });

  it("scheitert der fsync auf den Ordner einer schon liegenden Datei, scheitert speichern", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    await speicher.speichern(inhalt);
    eingriff.ordner = ordnerVon(speicher, inhalt);
    eingriff.fehler = fehlerMit("EIO");
    await expect(speicher.speichern(inhalt)).rejects.toMatchObject({ code: "EIO" });
  });
});

// Über der Wurzel kann ein Eintrag aus einem früheren, abgebrochenen Lauf ungesichert sein: `mkdir` meldet neue Ordner
// nur dem Aufruf, der sie anlegt. Deshalb sichert der erste Aufruf je Prozess alle Ordner über der Wurzel.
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

  it.each(Object.entries(aufrufe))("liegen Wurzel und Datei schon, ungesichert, sichert %s auch die Ordner über der Wurzel", async (_, aufruf) => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    await liegtUngesichert(speicher, inhalt);
    await aufruf(speicher);
    expect(gesichert).toEqual(expect.arrayContaining(darueber(wurzel)));
  });

  // Aus dem TDD-Review der Commits des Maintainers, Befund 1: Unter #102 sicherte jeder Aufruf, was sein mkdir anlegte
  it("legt ein späteres speichern die Wurzel und den Ordner über ihr neu an, sichert es die Ordner über der Wurzel", async () => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    await speicher.speichern(inhalt);
    await rm(join(dir, "daten"), { recursive: true });
    gesichert.length = 0;
    await speicher.speichern(inhalt);
    expect(gesichert).toEqual(expect.arrayContaining([join(dir, "daten"), dir]));
  });

  it.each(["EINVAL", "EBADF"])("kennt ein Ordner über der Wurzel keinen fsync (%s), speichert es ohne ihn", async (code) => {
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "archiv") });
    eingriff.ordner = dir;
    eingriff.fehler = fehlerMit(code);
    const hash = await speicher.speichern(inhalt);
    expect(await readFile(speicher.pfad(hash))).toEqual(Buffer.from(inhalt));
  });
});

// Erst nach dem Umbenennen steht der Eintrag im Ordner, den der fsync sichern soll
describe.skipIf(process.platform === "win32")("dateispeicher, Reihenfolge", () => {
  it("sichert den Ordner der Datei erst, wenn sie unter ihrem Namen liegt", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const ziel = speicher.pfad(sha256Of(inhalt));
    const { erreicht, freigeben } = anhalten();
    eingriff.ordner = dirname(ziel);
    const lauf = speicher.speichern(inhalt);
    await erreicht;
    const liegtBeimFsync = existsSync(ziel);
    freigeben();
    await lauf;
    expect(liegtBeimFsync).toBe(true);
  });

  // Aus dem TDD-Review der Commits des Maintainers, Befund 2. README: „atomar geschrieben“
  it("scheitert der fsync der neuen Datei, liegt unter ihrem Namen nichts", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const ziel = speicher.pfad(sha256Of(inhalt));
    eingriff.ziel = ziel;
    eingriff.fehler = fehlerMit("EIO");
    await expect(speicher.speichern(inhalt)).rejects.toMatchObject({ code: "EIO" });
    expect(existsSync(ziel)).toBe(false);
  });
});

// Wie in secrets (`key-file-durable.ts`, #108): EINVAL meldet ein Dateisystem ohne fsync, EBADF ein System, das nur
// sichert, was zum Schreiben offen ist (die schon liegende Datei ist nur zum Lesen offen). Jeder andere Fehler bleibt
// einer, in der Wurzel auch EACCES.
describe.skipIf(process.platform === "win32")("dateispeicher, Dateisystem ohne fsync", () => {
  it.each(["EINVAL", "EBADF"])("speichert weiter, wenn der fsync auf einen Ordner in der Wurzel mit %s scheitert", async (code) => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    eingriff.ordner = ordnerVon(speicher, inhalt);
    eingriff.fehler = fehlerMit(code);
    const hash = await speicher.speichern(inhalt);
    expect(await readFile(speicher.pfad(hash))).toEqual(Buffer.from(inhalt));
  });

  it.each(["EINVAL", "EBADF"])("speichert weiter, wenn der fsync auf die neue Datei mit %s scheitert", async (code) => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    eingriff.ziel = speicher.pfad(sha256Of(inhalt));
    eingriff.fehler = fehlerMit(code);
    const hash = await speicher.speichern(inhalt);
    expect(await readFile(speicher.pfad(hash))).toEqual(Buffer.from(inhalt));
  });

  it.each(["EINVAL", "EBADF"])("sichert die Ordner weiter, wenn der fsync auf die schon liegende Datei mit %s scheitert", async (code) => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const ziel = await liegtUngesichert(speicher, inhalt);
    eingriff.datei = ziel;
    eingriff.fehler = fehlerMit(code);
    await speicher.speichern(inhalt);
    expect(gesichert).toContain(dirname(ziel));
  });

  it("in der Wurzel lässt EACCES beim fsync speichern scheitern, anders als über ihr", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    eingriff.ordner = ordnerVon(speicher, inhalt);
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
