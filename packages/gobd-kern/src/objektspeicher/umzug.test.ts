import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, sha256Of } from "../dateispeicher.ts";
import type { Verschluesselung } from "../schema.ts";
import { neuerInhalt, testZiel, vorbei } from "../testing/s3.ts";
import { testVerschluesselung } from "../testing/verschluesselung.ts";
import { objektspeicher } from "./index.ts";

// Umzug zwischen Dateisystem und Bucket, gegen einen echten S3-Dienst (Garage aus scripts/garage-test.sh); ohne
// TEST_S3_URL übersprungen

async function alle<T>(eintraege: AsyncIterable<T>): Promise<T[]> {
  const liste: T[] = [];
  for await (const eintrag of eintraege) liste.push(eintrag);
  return liste;
}

describe.skipIf(!testZiel)("objektspeicher und dateispeicher: Umzug", () => {
  const s3 = testZiel as NonNullable<typeof testZiel>;

  describe("Umzug zwischen Dateisystem und Bucket, ohne zu entschlüsseln", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "gobd-kern-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });
    const schluessel = testVerschluesselung();
    const datei = () => dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei", verschluesselung: schluessel });
    const bucket = () => objektspeicher({ ...s3, bezeichnung: "Belegdatei", verschluesselung: schluessel });

    it("eine verschlüsselte Datei liest sich, Byte für Byte in den Bucket kopiert, als Objekt unter demselben Namen", async () => {
      const inhalt = neuerInhalt("Rechnung");
      const hash = await datei().speichern(inhalt);
      expect(bucket().name(hash)).toBe(datei().name(hash));
      // Kopiert wie ein Werkzeug ohne den Schlüssel
      await vorbei(s3, datei().name(hash), await readFile(datei().pfad(hash)));
      expect(new Uint8Array(await bucket().laden(hash))).toEqual(inhalt);
      expect(await bucket().pruefen(hash)).toBe("ok");
    });

    it("und zurück: ein Objekt liest sich, Byte für Byte ins Dateisystem kopiert, als Datei unter demselben Namen", async () => {
      const inhalt = neuerInhalt("Quittung");
      const hash = await bucket().speichern(inhalt);
      await mkdir(dirname(datei().pfad(hash)), { recursive: true });
      await writeFile(datei().pfad(hash), (await vorbei(s3, bucket().name(hash))) as Uint8Array);
      expect(new Uint8Array(await datei().laden(hash))).toEqual(inhalt);
      expect(await alle(datei().auflisten())).toEqual([expect.objectContaining({ art: "verschluesselt", name: bucket().name(hash) })]);
    });

    it("über das Paket, ohne neu zu verschlüsseln: rohLaden → rohSpeichern in den Bucket und zurück, Byte für Byte", async () => {
      const inhalt = neuerInhalt("Rechnung");
      const hash = await datei().speichern(inhalt);
      const name = datei().name(hash);
      const roh = new Uint8Array(await datei().rohLaden(name));
      expect(await bucket().rohSpeichern(name, roh)).toBe(hash);
      expect(await vorbei(s3, name)).toEqual(roh);
      expect(new Uint8Array(await bucket().laden(hash))).toEqual(inhalt);
      const zurueck = new Uint8Array(await bucket().rohLaden(name));
      expect(zurueck).toEqual(roh);
      await rm(dir, { recursive: true, force: true });
      expect(await datei().rohSpeichern(name, zurueck)).toBe(hash);
      expect(new Uint8Array(await readFile(datei().pfad(hash)))).toEqual(roh);
      expect(new Uint8Array(await datei().laden(hash))).toEqual(inhalt);
    });

    it("Angriff: rohSpeichern im Bucket nimmt fremde Bytes nicht und schreibt nichts; rohLaden prüft wie laden", async () => {
      const a = await datei().speichern(neuerInhalt("A"));
      const rohA = await datei().rohLaden(datei().name(a));
      const b = bucket().name(sha256Of(neuerInhalt("B")));
      await expect(bucket().rohSpeichern(b, rohA)).rejects.toThrow(`Belegdatei ${b} ist beschädigt`);
      expect(await bucket().nachsehen(b)).toBeUndefined();
      await expect(bucket().rohLaden(b)).rejects.toMatchObject({ code: "ENOENT" });
      await bucket().rohSpeichern(bucket().name(a), rohA);
      await vorbei(s3, bucket().name(a), neuerInhalt("Fälschung"));
      await expect(bucket().rohLaden(bucket().name(a))).rejects.toThrow(`Belegdatei ${bucket().name(a)} ist beschädigt`);
      const anderer = objektspeicher({ ...s3, verschluesselung: testVerschluesselung(undefined, "t2") });
      await expect(bucket().rohLaden(anderer.name(a))).rejects.toThrow("Ungültiger Name eines Objekts");
      await expect(bucket().rohSpeichern(anderer.name(a), rohA)).rejects.toThrow("Ungültiger Name eines Objekts");
    });

    it("Angriff: Bytes, die sich mit dem Schlüssel unter dem Namen öffnen lassen, deren Inhalt aber einen anderen Namen hat, nimmt der Bucket nicht", async () => {
      const x = neuerInhalt("Rechnung X");
      const nameY = bucket().name(sha256Of(neuerInhalt("Rechnung Y")));
      // Mit dem Schlüssel (oder einer Verschlüsselung, die den Namen nicht bindet) liegt X unter dem Namen von Y
      const untergeschoben = schluessel.verschluesseln(x, nameY);
      await expect(bucket().rohSpeichern(nameY, untergeschoben)).rejects.toThrow(`Belegdatei ${nameY} ist beschädigt`);
      expect(await bucket().nachsehen(nameY)).toBeUndefined();
      expect(await bucket().nachsehen(bucket().name(sha256Of(x)))).toBeUndefined();
    });
  });

  describe("Umzug ohne Verschlüsselung und mit leerer Datei", () => {
    let dir: string;
    beforeEach(async () => {
      dir = await mkdtemp(join(tmpdir(), "gobd-kern-"));
    });
    afterEach(async () => {
      await rm(dir, { recursive: true, force: true });
    });

    it("Angriff: unverschlüsselt Byte für Byte in den Bucket und zurück; fremde Bytes nimmt der Bucket nicht, ein verändertes Objekt lädt er nicht", async () => {
      const datei = dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei" });
      const bucket = objektspeicher({ ...s3, bezeichnung: "Belegdatei" });
      const inhalt = neuerInhalt("Rechnung");
      const hash = await datei.speichern(inhalt);
      const name = datei.name(hash);
      const roh = new Uint8Array(await datei.rohLaden(name));
      expect(await bucket.rohSpeichern(name, roh)).toBe(hash);
      expect(await vorbei(s3, name)).toEqual(inhalt);
      expect(new Uint8Array(await bucket.rohLaden(name))).toEqual(inhalt);
      const b = bucket.name(sha256Of(neuerInhalt("B")));
      await expect(bucket.rohSpeichern(b, roh)).rejects.toThrow(`Belegdatei ${b} ist beschädigt`);
      expect(await bucket.nachsehen(b)).toBeUndefined();
      await vorbei(s3, name, neuerInhalt("Fälschung"));
      await expect(bucket.rohLaden(name)).rejects.toThrow(`Belegdatei ${name} ist beschädigt`);
    });

    it.each([
      { art: "verschlüsselt", verschluesselung: testVerschluesselung() as Verschluesselung | undefined },
      { art: "unverschlüsselt", verschluesselung: undefined },
    ])("eine leere Datei zieht $art in den Bucket und zurück", async ({ verschluesselung }) => {
      const datei = dateispeicher({ verzeichnis: () => dir, verschluesselung });
      const bucket = objektspeicher({ ...s3, verschluesselung });
      const hash = await datei.speichern(new Uint8Array());
      const name = datei.name(hash);
      const roh = new Uint8Array(await datei.rohLaden(name));
      expect(await bucket.rohSpeichern(name, roh)).toBe(hash);
      const zurueck = new Uint8Array(await bucket.rohLaden(name));
      await rm(dir, { recursive: true, force: true });
      expect(await datei.rohSpeichern(name, zurueck)).toBe(hash);
      expect((await datei.laden(hash)).length).toBe(0);
    });
  });
});
