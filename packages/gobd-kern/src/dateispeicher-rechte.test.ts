import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, sha256Of } from "./dateispeicher.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gobd-kern-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const inhalt = new TextEncoder().encode("Rechnung 2026-001 über 119,00 €");

/** Ohne umask halten nur die Rechte, die das Paket selbst verlangt, andere Nutzer fern */
async function ohneUmask<T>(aufruf: () => Promise<T>): Promise<T> {
  const umask = process.umask(0);
  try {
    return await aufruf();
  } finally {
    process.umask(umask);
  }
}

const rechte = async (pfad: string) => ((await stat(pfad)).mode & 0o7777).toString(8);

describe.skipIf(process.platform === "win32")("dateispeicher, Rechte der Ordner", () => {
  it("Angriff: andere Nutzer des Rechners schreiben nicht in die Ordner, die speichern anlegt", async () => {
    // Wer in einen Ordner schreiben darf, löscht oder ersetzt die Dateien darin, gleich welche Rechte sie haben. Die
    // Ordner sind deshalb für dieselben offen wie die Dateien (0640), zum Lesen und Betreten: 0750, auch über der Wurzel.
    const wurzel = join(dir, "daten", "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    const hash = await ohneUmask(() => speicher.speichern(inhalt));
    const angelegt = [join(dir, "daten"), wurzel, join(wurzel, hash.slice(0, 2))];
    expect(await Promise.all(angelegt.map(rechte))).toEqual(["750", "750", "750"]);
    expect(await rechte(speicher.pfad(hash))).toBe("640");
  });

  it("Angriff: verschlüsselt gilt dasselbe für enc, den Ordner des Schlüssels und die Ordner darin", async () => {
    const wurzel = join(dir, "archiv");
    const speicher = dateispeicher({ verzeichnis: () => wurzel, verschluesselung: testVerschluesselung() });
    const hash = await ohneUmask(() => speicher.speichern(inhalt));
    const angelegt = [wurzel, join(wurzel, "enc"), join(wurzel, "enc", "t1"), dirname(speicher.pfad(hash))];
    expect(angelegt[3]).toBe(join(wurzel, "enc", "t1", speicher.name(hash).slice(-64, -62)));
    expect(await Promise.all(angelegt.map(rechte))).toEqual(["750", "750", "750", "750"]);
    expect(await rechte(speicher.pfad(hash))).toBe("640");
  });

  it.runIf(process.getuid?.() === 0 && existsSync("/usr/bin/su"))("Angriff: ein anderer Nutzer löscht eine archivierte Datei", async ({ skip }) => {
    const alsNobody = (befehl: string) => spawnSync("su", ["-s", "/bin/sh", "nobody", "-c", befehl]).status;
    // Der Ordner darüber wie /srv: Andere kommen durch, schreiben dürfen sie dort nicht
    await chmod(dir, 0o755);
    // Hält su oder ein Ordner darüber den anderen Nutzer fern, lässt sich der Angriff nicht versuchen
    skip(alsNobody(`test -d '${dir}'`) !== 0, "der Nutzer nobody erreicht den temporären Ordner nicht");
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "archiv") });
    const hash = await ohneUmask(() => speicher.speichern(inhalt));
    alsNobody(`rm -f '${speicher.pfad(hash)}'`);
    expect(await speicher.pruefen(hash)).toBe("ok");
  });

  it("lässt einem Ordner, den es schon gibt, seine Rechte", async () => {
    // 0775 wie bei einer gemeinsamen Gruppe, 1777 wie /tmp: Solche Ordner richtet der Betreiber ein
    for (const vorhanden of [0o775, 0o1777, 0o755]) {
      const wurzel = join(dir, `archiv-${vorhanden.toString(8)}`);
      const ordner = join(wurzel, sha256Of(inhalt).slice(0, 2));
      await mkdir(ordner, { recursive: true });
      await chmod(wurzel, vorhanden);
      await chmod(ordner, vorhanden);
      await ohneUmask(() => dateispeicher({ verzeichnis: () => wurzel }).speichern(inhalt));
      expect([await rechte(wurzel), await rechte(ordner)]).toEqual([vorhanden.toString(8), vorhanden.toString(8)]);
    }
  });
});
