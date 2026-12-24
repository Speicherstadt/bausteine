import { copyFile, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, type Speichereintrag } from "./dateispeicher.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

/*
 * Angriffe aus der Sicherheitsprüfung von Speicherstadt/bausteine#97: Wer unter der Wurzel schreiben darf, tauscht
 * einen Ordner unter enc/<id>/ gegen eine Verknüpfung nach außen, nachdem die App ihn als echten Ordner gesehen hat.
 * Liste und Entfernen kennen nur Namen in der Form eines Hashes, also trifft kein Name aus der Liste eine Datei mit
 * anderem Namen außerhalb der Wurzel; `nachsehen` unter der Sperre erkennt den getauschten Ordner.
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
const SCHEMA = /^enc\/t1\/([0-9a-f]{2})\/\1[0-9a-f]{62}$/;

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

/** Wie `verwaisteEntfernen`, aber erst nach einem Blick mit `nachsehen`, wie eine App es unter ihrer Sperre tut */
async function verwaisteNachsehenUndEntfernen(eintraege: Speichereintrag[], bekannt: Set<string>) {
  for (const eintrag of eintraege) {
    if (eintrag.art !== "verschluesselt" || bekannt.has(eintrag.name)) continue;
    const jetzt = await speicher().nachsehen(eintrag.name);
    if (jetzt?.groesse === eintrag.groesse && jetzt.geaendert.getTime() === eintrag.geaendert.getTime()) await speicher().dateiEntfernen(eintrag.name);
  }
}

const namen = (liste: Speichereintrag[]) => liste.map((eintrag) => (eintrag.art === "datei" ? eintrag.sha256 : eintrag.name));

describe("dateispeicher verschlüsselt, Ordner nach dem Auflisten getauscht", () => {
  it("Angriff: ein nach dem Auflisten gegen eine Verknüpfung getauschter fremder Ordner unter enc/<id> lässt dateiEntfernen keine Datei außerhalb löschen", async () => {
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

  it("Angriff: ein nach dem Auflisten gegen eine Verknüpfung getauschter Ordner enc/<id>/ab erkennt nachsehen, und das Aufräumen entfernt nichts außerhalb", async () => {
    const verwaist = await speicher().speichern(text("verwaist"));
    const name = speicher().name(verwaist);
    const liste = await alle(speicher().auflisten());
    expect(namen(liste)).toEqual([name]);

    // Draußen eine Datei, die wie die verwaiste heißt, mit derselben Größe und Zeit, etwa die eines anderen Speichers:
    // Ohne den Blick auf die Ordner hielte das Aufräumen sie für die verwaiste
    const [eintrag] = liste as [Speichereintrag];
    const draussen = join(aussen, name.slice(-64));
    await copyFile(speicher().pfad(verwaist), draussen);
    await utimes(draussen, eintrag.geaendert, eintrag.geaendert);
    const ordner = dirname(speicher().pfad(verwaist));
    await rename(ordner, `${ordner}-weg`);
    await symlink(aussen, ordner);

    expect(await speicher().nachsehen(name)).toBeUndefined();
    await verwaisteNachsehenUndEntfernen(liste, new Set());
    expect((await readdir(aussen)).sort()).toEqual(["authorized_keys", name.slice(-64)].sort());
  });

  it("Angriff: ein nach dem Auflisten gegen eine Verknüpfung getauschtes enc/<id> lässt dateiEntfernen keine Datei außerhalb löschen", async () => {
    const hash = await speicher().speichern(text("Rechnung"));
    await writeFile(join(wurzel, "enc", "t1", "authorized_keys"), "Müll");
    const liste = await alle(speicher().auflisten());
    expect(namen(liste)).toEqual([speicher().name(hash)]);

    await rename(join(wurzel, "enc", "t1"), join(wurzel, "enc", "t1-weg"));
    await symlink(aussen, join(wurzel, "enc", "t1"));
    // Draußen liegt unter dem Namen eine Datei: Wer der Verknüpfung folgte, fände sie
    const [fach, hmac] = speicher().name(hash).split("/").slice(2) as [string, string];
    await mkdir(join(aussen, fach));
    await copyFile(join(wurzel, "enc", "t1-weg", fach, hmac), join(aussen, fach, hmac));

    expect(await speicher().nachsehen(speicher().name(hash))).toBeUndefined();
    await verwaisteEntfernen(liste, new Set([speicher().name(hash)]));
    await expect(speicher().dateiEntfernen("enc/t1/authorized_keys")).rejects.toThrow("Ungültiger Name einer Datei");
    expect((await readdir(aussen)).sort()).toEqual(["authorized_keys", fach].sort());
    expect(await readdir(join(aussen, fach))).toEqual([hmac]);
  });

  it("Angriff: dateiEntfernen und restEntfernen entfernen keinen Ordner samt Inhalt unter einem gültigen Namen", async () => {
    const hash = await speicher().speichern(text("Rechnung"));
    const name = speicher().name(hash);
    expect(name).toMatch(SCHEMA);
    const gueltig = `enc/t1/cc/${"c".repeat(64)}`;
    const ordner = join(wurzel, ...gueltig.split("/"));
    const restOrdner = `${ordner}.0123456789ab.tmp`;
    await mkdir(ordner, { recursive: true });
    await writeFile(join(ordner, "inhalt"), await readFile(speicher().pfad(hash)));
    await mkdir(restOrdner);
    await writeFile(join(restOrdner, "inhalt"), "Teil");

    await expect(speicher().dateiEntfernen(gueltig)).rejects.toThrow();
    await expect(speicher().restEntfernen(`${gueltig}.0123456789ab.tmp`)).rejects.toThrow();
    expect(await speicher().nachsehen(gueltig)).toBeUndefined();
    expect(await readdir(ordner)).toEqual(["inhalt"]);
    expect(await readdir(restOrdner)).toEqual(["inhalt"]);
  });
});
