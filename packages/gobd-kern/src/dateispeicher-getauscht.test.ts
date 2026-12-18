import { mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, type Speichereintrag } from "./dateispeicher.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

/*
 * Angriffe aus der Sicherheitsprüfung von Speicherstadt/bausteine#97: Wer unter der Wurzel schreiben darf, tauscht
 * einen Ordner unter enc/<id>/ gegen eine Verknüpfung nach außen, nachdem die App ihn als echten Ordner gesehen hat.
 * Liste und Entfernen kennen nur Namen in der Form eines Hashes direkt unter enc/<id>/, also trifft kein Name aus der
 * Liste eine Datei mit anderem Namen außerhalb der Wurzel.
 */

let dir: string;
let wurzel: string;
let aussen: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gobd-kern-getauscht-"));
  wurzel = join(dir, "speicher");
  aussen = join(dir, "aussen");
  await mkdir(aussen, { recursive: true });
  // Eine Datei außerhalb des Speichers, die der Prozess der App löschen darf
  await writeFile(join(aussen, "authorized_keys"), "ssh-ed25519 AAAA… betreiber");
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const schluessel = testVerschluesselung();
const speicher = () => dateispeicher({ verzeichnis: () => wurzel, bezeichnung: "Belegdatei", verschluesselung: schluessel });
const text = (wert: string) => new TextEncoder().encode(wert);

async function alle(eintraege: AsyncIterable<Speichereintrag>): Promise<Speichereintrag[]> {
  const liste: Speichereintrag[] = [];
  for await (const eintrag of eintraege) liste.push(eintrag);
  return liste;
}

/** Wie das Aufräumen einer App: Was nicht zu einem bekannten Namen gehört, ist verwaist und wird entfernt */
async function verwaisteEntfernen(eintraege: Speichereintrag[], bekannt: Set<string>) {
  for (const eintrag of eintraege) {
    if (eintrag.art === "verschluesselt" && !bekannt.has(eintrag.name)) await speicher().dateiEntfernen(eintrag.name);
  }
}

const namen = (liste: Speichereintrag[]) => liste.map((eintrag) => (eintrag.art === "datei" ? eintrag.sha256 : eintrag.name));

describe("dateispeicher verschlüsselt, Ordner nach dem Auflisten getauscht", () => {
  it("Angriff: ein nach dem Auflisten gegen eine Verknüpfung getauschter Ordner unter enc/<id> lässt dateiEntfernen keine Datei außerhalb löschen", async () => {
    const hash = await speicher().speichern(text("Rechnung"));
    // Ein echter Ordner mit einer Datei, die das Aufräumen für verwaist halten könnte
    await mkdir(join(wurzel, "enc", "t1", "fach"));
    await writeFile(join(wurzel, "enc", "t1", "fach", "authorized_keys"), "Müll");
    const liste = await alle(speicher().auflisten());
    expect(namen(liste)).toEqual([speicher().name(hash)]);

    // Zwischen Auflisten und Entfernen: der Ordner wird zur Verknüpfung nach außen
    await rm(join(wurzel, "enc", "t1", "fach"), { recursive: true });
    await symlink(aussen, join(wurzel, "enc", "t1", "fach"));

    await verwaisteEntfernen(liste, new Set([speicher().name(hash)]));
    await expect(speicher().dateiEntfernen("enc/t1/fach/authorized_keys")).rejects.toThrow("Ungültiger Name einer Datei");
    expect(await readdir(aussen)).toEqual(["authorized_keys"]);
    expect(await speicher().pruefen(hash)).toBe("ok");
  });

  it("Angriff: ein nach dem Auflisten gegen eine Verknüpfung getauschtes enc/<id> lässt dateiEntfernen keine Datei außerhalb löschen", async () => {
    const hash = await speicher().speichern(text("Rechnung"));
    await writeFile(join(wurzel, "enc", "t1", "authorized_keys"), "Müll");
    const liste = await alle(speicher().auflisten());
    expect(namen(liste)).toEqual([speicher().name(hash)]);

    await rename(join(wurzel, "enc", "t1"), join(wurzel, "enc", "t1-weg"));
    await symlink(aussen, join(wurzel, "enc", "t1"));

    await verwaisteEntfernen(liste, new Set([speicher().name(hash)]));
    await expect(speicher().dateiEntfernen("enc/t1/authorized_keys")).rejects.toThrow("Ungültiger Name einer Datei");
    expect(await readdir(aussen)).toEqual(["authorized_keys"]);
  });

  it("Angriff: dateiEntfernen und restEntfernen entfernen keinen Ordner samt Inhalt unter einem gültigen Namen", async () => {
    const hash = await speicher().speichern(text("Rechnung"));
    const name = speicher().name(hash);
    const ordner = join(wurzel, "enc", "t1", "c".repeat(64));
    const restOrdner = `${ordner}.0123456789ab.tmp`;
    await mkdir(ordner);
    await writeFile(join(ordner, "inhalt"), await readFile(speicher().pfad(hash)));
    await mkdir(restOrdner);
    await writeFile(join(restOrdner, "inhalt"), "Teil");

    await expect(speicher().dateiEntfernen(`enc/t1/${"c".repeat(64)}`)).rejects.toThrow();
    await expect(speicher().restEntfernen(`enc/t1/${"c".repeat(64)}.0123456789ab.tmp`)).rejects.toThrow();
    expect(await readdir(ordner)).toEqual(["inhalt"]);
    expect(await readdir(restOrdner)).toEqual(["inhalt"]);
    expect(name).toMatch(/^enc\/t1\/[0-9a-f]{64}$/);
  });
});
