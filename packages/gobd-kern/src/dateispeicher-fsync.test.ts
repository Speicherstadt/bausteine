import type * as fs from "node:fs/promises";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dateispeicher } from "./dateispeicher.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

/** Ordner, auf die `speichern` fsync aufgerufen hat, in der Reihenfolge der Aufrufe */
const gesichert: string[] = [];

vi.mock("node:fs/promises", async (original) => {
  const echt = await original<typeof fs>();
  const open: typeof echt.open = async (pfad, ...rest) => {
    const handle = await echt.open(pfad, ...rest);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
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
  await rm(dir, { recursive: true, force: true });
});

const inhalt = new TextEncoder().encode("Rechnung 2026-001 über 119,00 €");

// Ein neuer Eintrag in einem Ordner überlebt einen Absturz erst mit fsync auf diesen Ordner (fsync(2), DESCRIPTION).
describe.skipIf(process.platform === "win32")("dateispeicher, fsync auf neu angelegte Ordner", () => {
  it("sichert jeden Ordner, den speichern anlegt, und den Ordner darüber", async () => {
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    const hash = await speicher.speichern(inhalt);
    const ordner = dirname(speicher.pfad(hash));
    expect([...gesichert].sort()).toEqual([dir, join(dir, "daten"), wurzel, ordner].sort());
  });

  it("verschlüsselt ebenso bis über enc und den Ordner des Schlüssels", async () => {
    await mkdir(join(dir, "archiv"));
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "archiv"), verschluesselung: testVerschluesselung() });
    const hash = await speicher.speichern(inhalt);
    const ordner = dirname(speicher.pfad(hash));
    expect([...gesichert].sort()).toEqual([join(dir, "archiv"), join(dir, "archiv", "enc"), join(dir, "archiv", "enc", "t1"), ordner].sort());
  });

  it("sichert ohne neuen Ordner nur den Ordner der Datei", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = await speicher.speichern(inhalt);
    await rm(speicher.pfad(hash));
    gesichert.length = 0;
    await speicher.speichern(inhalt);
    expect(gesichert).toEqual([dirname(speicher.pfad(hash))]);
  });
});
