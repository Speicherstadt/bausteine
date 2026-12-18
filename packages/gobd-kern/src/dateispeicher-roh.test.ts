import { lstat, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, sha256Of } from "./dateispeicher.ts";
import type { Verschluesselung } from "./schema.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

// Rohes Lesen und Schreiben unter einem Namen (ein Umzug ohne neu zu verschlüsseln, Byte für Byte) und das Ablegen,
// das speichern und rohSpeichern teilen

let quelleDir: string;
let zielDir: string;
beforeEach(async () => {
  quelleDir = await mkdtemp(join(tmpdir(), "gobd-kern-quelle-"));
  zielDir = await mkdtemp(join(tmpdir(), "gobd-kern-ziel-"));
});
afterEach(async () => {
  await rm(quelleDir, { recursive: true, force: true });
  await rm(zielDir, { recursive: true, force: true });
});

const text = (wert: string) => new TextEncoder().encode(wert);
const schluessel = testVerschluesselung();
const arten = [
  { art: "verschlüsselt", verschluesselung: schluessel },
  { art: "unverschlüsselt", verschluesselung: undefined },
];
const fehlt = (pfad: string) =>
  lstat(pfad).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );

describe.each(arten)("rohLaden und rohSpeichern, $art", ({ verschluesselung }) => {
  const quelle = () => dateispeicher({ verzeichnis: () => quelleDir, bezeichnung: "Belegdatei", verschluesselung });
  const ziel = () => dateispeicher({ verzeichnis: () => zielDir, bezeichnung: "Belegdatei", verschluesselung });

  it("rohLaden gibt die Datei, wie sie liegt; rohSpeichern legt sie Byte für Byte unter demselben Namen ab", async () => {
    const inhalt = text("Rechnung 2026-001");
    const hash = await quelle().speichern(inhalt);
    const name = quelle().name(hash);
    const roh = await quelle().rohLaden(name);
    expect(new Uint8Array(roh)).toEqual(new Uint8Array(await readFile(quelle().pfad(hash))));
    expect(await ziel().rohSpeichern(name, roh)).toBe(hash);
    expect(new Uint8Array(await readFile(ziel().pfad(hash)))).toEqual(new Uint8Array(roh));
    expect(new Uint8Array(await ziel().laden(hash))).toEqual(inhalt);
    expect(await ziel().pruefen(hash)).toBe("ok");
    expect(await ziel().nachsehen(name)).toMatchObject({ groesse: roh.length });
  });

  it("rohSpeichern lässt eine unbeschädigte Datei unter dem Namen, wie sie ist, und ersetzt eine beschädigte", async () => {
    const inhalt = text("Rechnung 2026-002");
    const hash = await quelle().speichern(inhalt);
    const name = quelle().name(hash);
    const roh = await quelle().rohLaden(name);
    await ziel().speichern(inhalt);
    const vorhanden = await readFile(ziel().pfad(hash));
    expect(await ziel().rohSpeichern(name, roh)).toBe(hash);
    expect(await readFile(ziel().pfad(hash))).toEqual(vorhanden);
    await writeFile(ziel().pfad(hash), "beschädigt");
    expect(await ziel().rohSpeichern(name, roh)).toBe(hash);
    expect(new Uint8Array(await readFile(ziel().pfad(hash)))).toEqual(new Uint8Array(roh));
  });

  it("Angriff: rohSpeichern nimmt keine Bytes, die nicht die Datei unter dem Namen sind, und schreibt nichts", async () => {
    const a = await quelle().speichern(text("Rechnung A"));
    const b = await quelle().speichern(text("Rechnung B"));
    const rohA = await quelle().rohLaden(quelle().name(a));
    const verfaelscht = Uint8Array.from(rohA);
    verfaelscht[verfaelscht.length - 1] = (verfaelscht.at(-1) ?? 0) ^ 1;
    for (const [name, bytes] of [
      [quelle().name(b), rohA],
      [quelle().name(a), verfaelscht],
      [quelle().name(a), new Uint8Array()],
    ] as const) {
      await expect(ziel().rohSpeichern(name, bytes)).rejects.toThrow(`Belegdatei ${name} ist beschädigt`);
    }
    expect(await fehlt(ziel().pfad(a))).toBe(true);
    expect(await fehlt(ziel().pfad(b))).toBe(true);
  });

  it("rohLaden: eine fehlende Datei wirft mit ENOENT, eine veränderte wie eine beschädigte", async () => {
    const hash = await quelle().speichern(text("Rechnung 2026-003"));
    const name = quelle().name(hash);
    await expect(quelle().rohLaden(quelle().name(sha256Of(text("nie gespeichert"))))).rejects.toMatchObject({ code: "ENOENT" });
    await writeFile(quelle().pfad(hash), "verändert");
    await expect(quelle().rohLaden(name)).rejects.toThrow(`Belegdatei ${name} ist beschädigt`);
  });
});

describe("rohLaden und rohSpeichern, Namen", () => {
  const speicher = () => dateispeicher({ verzeichnis: () => quelleDir, verschluesselung: schluessel });
  const klar = () => dateispeicher({ verzeichnis: () => quelleDir });

  it("Angriff: Namen außerhalb des eigenen Schemas lehnen beide ab, auch die eines anderen Schlüssels", async () => {
    const hash = sha256Of(text("Rechnung"));
    const anderer = dateispeicher({ verzeichnis: () => quelleDir, verschluesselung: testVerschluesselung(undefined, "t2") });
    const roh = await speicher().rohLaden(speicher().name(await speicher().speichern(text("Rechnung"))));
    const falsche = [
      anderer.name(hash),
      klar().name(hash),
      `${speicher().name(hash)}.0123456789ab.tmp`,
      `enc/t1/../t2/${anderer.name(hash).slice(7)}`,
      "../ab/abcdef",
      `/${speicher().name(hash)}`,
    ];
    for (const name of falsche) {
      await expect(speicher().rohLaden(name), name).rejects.toThrow("Ungültiger Name einer Datei");
      await expect(speicher().rohSpeichern(name, roh), name).rejects.toThrow("Ungültiger Name einer Datei");
    }
    await expect(klar().rohLaden(speicher().name(hash))).rejects.toThrow("Ungültiger Name einer Datei");
  });

  it("rohLaden wie laden: mit einem falschen Schlüssel meldet sich eine fehlende Datei wie eine beschädigte", async () => {
    const hash = await speicher().speichern(text("Rechnung"));
    const falsch = dateispeicher({ verzeichnis: () => quelleDir, bezeichnung: "Belegdatei", verschluesselung: testVerschluesselung(undefined, "t9") });
    const name = falsch.name(hash);
    const fehler = await falsch.rohLaden(name).then(
      () => undefined,
      (error: unknown) => error as NodeJS.ErrnoException,
    );
    expect(fehler?.message).toBe(`Belegdatei ${name} ist beschädigt`);
    expect(fehler?.code).toBeUndefined();
    await expect(speicher().rohLaden(speicher().name(sha256Of(text("nie gespeichert"))))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("Angriff: Bytes, die sich mit dem Schlüssel unter dem Namen öffnen lassen, deren Inhalt aber einen anderen Namen hat, nehmen rohSpeichern und rohLaden nicht", async () => {
    const x = text("Rechnung X");
    const nameY = speicher().name(sha256Of(text("Rechnung Y")));
    // Mit dem Schlüssel (oder einer Verschlüsselung, die den Namen nicht bindet) liegt X unter dem Namen von Y
    const untergeschoben = schluessel.verschluesseln(x, nameY);
    await expect(speicher().rohSpeichern(nameY, untergeschoben)).rejects.toThrow(`Datei ${nameY} ist beschädigt`);
    expect(await speicher().nachsehen(nameY)).toBeUndefined();
    const pfad = join(quelleDir, ...nameY.split("/"));
    await mkdir(dirname(pfad), { recursive: true });
    await writeFile(pfad, untergeschoben);
    await expect(speicher().rohLaden(nameY)).rejects.toThrow(`Datei ${nameY} ist beschädigt`);
  });
});

describe("Ablegen", () => {
  it("rohSpeichern legt die geprüften Bytes ab, auch wenn der Aufrufer seinen Puffer währenddessen ändert", async () => {
    const speicher = dateispeicher({ verzeichnis: () => quelleDir, verschluesselung: schluessel });
    const inhalt = text("Rechnung 2026-004");
    const hash = sha256Of(inhalt);
    const roh = Uint8Array.from(schluessel.verschluesseln(inhalt, speicher.name(hash)));
    const laeuft = speicher.rohSpeichern(speicher.name(hash), roh);
    roh.fill(0);
    expect(await laeuft).toBe(hash);
    expect(await speicher.pruefen(hash)).toBe("ok");
  });

  it("speichern sieht erst nach, dann verschlüsselt es: eine unbeschädigte Dublette nicht noch einmal", async () => {
    const zaehler = { verschluesselt: 0 };
    const verschluesselung: Verschluesselung = {
      ...schluessel,
      verschluesseln(klartext, name) {
        zaehler.verschluesselt++;
        return schluessel.verschluesseln(klartext, name);
      },
    };
    const speicher = dateispeicher({ verzeichnis: () => quelleDir, verschluesselung });
    await speicher.speichern(text("Rechnung 2026-001"));
    await speicher.speichern(text("Rechnung 2026-001"));
    expect(zaehler.verschluesselt).toBe(1);
  });
});
