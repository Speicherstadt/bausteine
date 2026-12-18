import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, sha256Of } from "../dateispeicher.ts";
import { neuerInhalt, testZiel, vorbei } from "../testing/s3.ts";
import { testVerschluesselung } from "../testing/verschluesselung.ts";
import { objektspeicher } from "./index.ts";

// Gegen einen echten S3-Dienst (Garage aus scripts/garage-test.sh); ohne TEST_S3_URL übersprungen
const ziel = testZiel;

async function alle<T>(eintraege: AsyncIterable<T>): Promise<T[]> {
  const liste: T[] = [];
  for await (const eintrag of eintraege) liste.push(eintrag);
  return liste;
}

describe.skipIf(!ziel)("objektspeicher gegen S3", () => {
  const s3 = ziel as NonNullable<typeof ziel>;
  const speicher = () => objektspeicher({ ...s3, bezeichnung: "Belegdatei" });

  it("legt die Datei unverändert unter ab/abcdef… ab, wie im Dateisystem", async () => {
    const inhalt = neuerInhalt();
    const hash = await speicher().speichern(inhalt);
    expect(hash).toBe(sha256Of(inhalt));
    expect(speicher().name(hash)).toBe(`${hash.slice(0, 2)}/${hash}`);
    expect(await vorbei(s3, `${hash.slice(0, 2)}/${hash}`)).toEqual(inhalt);
    expect(new Uint8Array(await speicher().laden(hash))).toEqual(inhalt);
    expect(await speicher().pruefen(hash)).toBe("ok");
  });

  it("Angriff: ein im Bucket veränderter Inhalt fällt beim Laden und Prüfen auf", async () => {
    const hash = await speicher().speichern(neuerInhalt());
    await vorbei(s3, speicher().name(hash), neuerInhalt("Fälschung"));
    await expect(speicher().laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
    expect(await speicher().pruefen(hash)).toBe("beschädigt");
  });

  it("ersetzt ein beschädigtes Objekt beim erneuten Speichern, wie das Dateisystem", async () => {
    const inhalt = neuerInhalt();
    const hash = await speicher().speichern(inhalt);
    await vorbei(s3, speicher().name(hash), neuerInhalt("Fälschung"));
    expect(await speicher().speichern(inhalt)).toBe(hash);
    expect(await vorbei(s3, speicher().name(hash))).toEqual(inhalt);
  });

  it("Angriff: ein vorab unter den Namen gelegtes falsches Objekt lässt speichern nicht ohne die echte Datei Erfolg melden", async () => {
    const app = speicher();
    const echt = neuerInhalt("Rechnung");
    const hash = sha256Of(echt);
    // Wer im Bucket schreiben darf und den Inhalt kennt, legt vor der App etwas anderes unter den Namen
    await vorbei(s3, app.name(hash), neuerInhalt("Fälschung"));
    const gespeichert = await app.speichern(echt).catch(() => undefined);
    // Sicher ist beides: speichern meldet einen Fehler, oder danach liegt die echte Datei im Bucket
    if (gespeichert) expect(new Uint8Array(await app.laden(hash))).toEqual(echt);
  });

  it("meldet eine fehlende Datei wie das Dateisystem (ENOENT) und prüft sie als „fehlt“", async () => {
    const hash = sha256Of(neuerInhalt());
    await expect(speicher().laden(hash)).rejects.toMatchObject({ code: "ENOENT", message: expect.stringContaining(hash) });
    expect(await speicher().pruefen(hash)).toBe("fehlt");
  });

  it("entfernt eine Datei; eine fehlende zu entfernen ist kein Fehler", async () => {
    const hash = await speicher().speichern(neuerInhalt());
    await speicher().entfernen(hash);
    expect(await speicher().pruefen(hash)).toBe("fehlt");
    await expect(speicher().entfernen(hash)).resolves.toBeUndefined();
  });

  it("prüft alle Dateien und nennt die Befunde in der Reihenfolge der Hashes", async () => {
    const gut = await speicher().speichern(neuerInhalt());
    const kaputt = await speicher().speichern(neuerInhalt());
    await vorbei(s3, speicher().name(kaputt), neuerInhalt("Fälschung"));
    const weg = sha256Of(neuerInhalt());
    expect(await speicher().pruefenAlle([gut, kaputt, weg])).toEqual({
      dateien: 3,
      befundAnzahl: 2,
      befunde: [
        { sha256: kaputt, befund: "beschädigt" },
        { sha256: weg, befund: "fehlt" },
      ],
    });
  });

  it("listet die eigenen Objekte mit Größe, Zeitpunkt und ETag und übergeht Fremdes im Bucket", async () => {
    const inhalt = neuerInhalt();
    const hash = await speicher().speichern(inhalt);
    const fremd = sha256Of(neuerInhalt());
    await vorbei(s3, `fremd/${fremd}`, neuerInhalt());
    await vorbei(s3, `${fremd.slice(0, 2)}/kein-hash`, neuerInhalt());
    await vorbei(s3, `${fremd.slice(0, 2)}/${fremd}.tmp`, neuerInhalt());
    const liste = await alle(speicher().auflisten());
    const eigen = liste.find((eintrag) => eintrag.sha256 === hash);
    expect(eigen).toMatchObject({ name: speicher().name(hash), groesse: inhalt.length, etag: expect.any(String) });
    expect(Math.abs((eigen?.geaendert.getTime() ?? 0) - Date.now())).toBeLessThan(60_000);
    expect(liste.every((eintrag) => /^[0-9a-f]{2}\/[0-9a-f]{64}$/.test(eintrag.name))).toBe(true);
    expect(liste.some((eintrag) => eintrag.name.includes(fremd))).toBe(false);
  });

  it("sieht ein Objekt nach und erkennt es am ETag wieder; ein fehlendes ist undefined", async () => {
    const hash = await speicher().speichern(neuerInhalt());
    const gelistet = (await alle(speicher().auflisten())).find((eintrag) => eintrag.sha256 === hash);
    const nachgesehen = await speicher().nachsehen(speicher().name(hash));
    expect(nachgesehen).toMatchObject({ name: speicher().name(hash), sha256: hash, groesse: gelistet?.groesse, etag: gelistet?.etag });
    await vorbei(s3, speicher().name(hash), neuerInhalt("anders"));
    expect((await speicher().nachsehen(speicher().name(hash)))?.etag).not.toBe(gelistet?.etag);
    expect(await speicher().nachsehen(speicher().name(sha256Of(neuerInhalt())))).toBeUndefined();
  });

  it("entfernt ein Objekt unter seinem Namen", async () => {
    const hash = await speicher().speichern(neuerInhalt());
    await speicher().objektEntfernen(speicher().name(hash));
    expect(await speicher().pruefen(hash)).toBe("fehlt");
  });

  it("Angriff: Namen außerhalb des eigenen Schemas lassen sich weder nachsehen noch entfernen", async () => {
    const hash = sha256Of(neuerInhalt());
    await vorbei(s3, `fremd/${hash}`, neuerInhalt());
    const anderesPraefix = hash.startsWith("00") ? "01" : "00";
    for (const name of [`fremd/${hash}`, `${hash.slice(0, 2)}/../fremd/${hash}`, `${anderesPraefix}/${hash}`, `enc/t1/${hash}`, "", hash]) {
      await expect(speicher().objektEntfernen(name), name).rejects.toThrow("Ungültiger Name");
      await expect(speicher().nachsehen(name), name).rejects.toThrow("Ungültiger Name");
    }
    expect(await vorbei(s3, `fremd/${hash}`)).toBeDefined();
  });

  it("meldet beim Entfernen einen Fehler des Dienstes, statt Erfolg vorzutäuschen", async () => {
    const hash = await speicher().speichern(neuerInhalt());
    const ohneBucket = objektspeicher({ ...s3, bucket: "gibt-es-nicht" });
    await expect(ohneBucket.entfernen(hash)).rejects.toThrow("NoSuchBucket");
    await expect(ohneBucket.objektEntfernen(speicher().name(hash))).rejects.toThrow("NoSuchBucket");
  });

  it("nennt auch beim Speichern und Nachsehen mit abgelehnten Zugangsdaten Grund und Code des Dienstes", async () => {
    const falsch = objektspeicher({ ...s3, bezeichnung: "Belegdatei", zugang: { ...s3.zugang, geheimnis: "0".repeat(64) } });
    await expect(falsch.speichern(neuerInhalt())).rejects.toThrow(/speichern: .*\(AccessDenied/);
    await expect(falsch.nachsehen(speicher().name(sha256Of(neuerInhalt())))).rejects.toThrow(/nachsehen: .*\(AccessDenied/);
  });

  it("meldet beim Nachsehen einen fehlenden Bucket als Fehler, nicht als fehlendes Objekt", async () => {
    const ohneBucket = objektspeicher({ ...s3, bucket: "gibt-es-nicht" });
    await expect(ohneBucket.nachsehen(speicher().name(sha256Of(neuerInhalt())))).rejects.toThrow("den Bucket gibt-es-nicht gibt es unter");
  });

  it("prüft den Zugang: Schreiben und Lesen im Bucket", async () => {
    await expect(speicher().zugangPruefen()).resolves.toBeUndefined();
  });

  it("nennt beim Zugang den Grund: abgelehnte Zugangsdaten, fehlender Bucket, Dienst nicht erreichbar", async () => {
    const falsch = objektspeicher({ ...s3, zugang: { ...s3.zugang, geheimnis: "0".repeat(64) } });
    await expect(falsch.zugangPruefen()).rejects.toThrow(/Zugang zum Bucket test prüfen: .*\(AccessDenied/);
    const ohneBucket = objektspeicher({ ...s3, bucket: "gibt-es-nicht" });
    await expect(ohneBucket.zugangPruefen()).rejects.toThrow("den Bucket gibt-es-nicht gibt es unter");
    const weg = objektspeicher({ ...s3, endpunkt: "http://127.0.0.1:9", zeitlimit: 2000 });
    await expect(weg.zugangPruefen()).rejects.toThrow("Objektspeicher http://127.0.0.1:9 nicht erreichbar");
  });

  it("fragt die Versionierung ab (Garage kennt keine: aus)", async () => {
    expect(await speicher().versionierung()).toBe("aus");
  });

  it("sagt, ob unverschlüsselte Objekte im Bucket liegen und unter welchen Schlüsseln verschlüsselte", async () => {
    expect(await objektspeicher({ ...s3, bucket: "test-leer" }).inhalt()).toEqual({ unverschluesselt: false, verschluesselt: [] });
    await speicher().speichern(neuerInhalt());
    expect((await speicher().inhalt()).unverschluesselt).toBe(true);
    await objektspeicher({ ...s3, verschluesselung: testVerschluesselung() }).speichern(neuerInhalt());
    await objektspeicher({ ...s3, verschluesselung: testVerschluesselung(undefined, "t2") }).speichern(neuerInhalt());
    const { unverschluesselt, verschluesselt } = await speicher().inhalt();
    expect(unverschluesselt).toBe(true);
    expect(verschluesselt).toEqual(expect.arrayContaining(["t1", "t2"]));
    expect(verschluesselt).toEqual([...verschluesselt].sort());
  });

  it("geht auch mit der Adressierung über den Host (<bucket>.<host>)", async () => {
    const host = objektspeicher({ ...s3, endpunkt: s3.endpunkt.replace("127.0.0.1", "localhost"), adressierung: "host" });
    const inhalt = neuerInhalt();
    const hash = await host.speichern(inhalt);
    expect(new Uint8Array(await speicher().laden(hash))).toEqual(inhalt);
    expect(new Uint8Array(await host.laden(hash))).toEqual(inhalt);
  });

  describe("mit Verschlüsselung", () => {
    const schluessel = testVerschluesselung();
    const geheim = () => objektspeicher({ ...s3, bezeichnung: "Belegdatei", verschluesselung: schluessel });

    it("legt kein Byte Klartext und keinen Hash im Namen ab; gleicher Inhalt bleibt ein Objekt", async () => {
      const inhalt = neuerInhalt("Rechnung an Erika Mustermann");
      const hash = await geheim().speichern(inhalt);
      const name = geheim().name(hash);
      expect(name).toMatch(/^enc\/t1\/([0-9a-f]{2})\/\1[0-9a-f]{62}$/);
      expect(name).not.toContain(hash);
      const roh = (await vorbei(s3, name)) as Uint8Array;
      expect(Buffer.from(roh).includes(Buffer.from("Erika"))).toBe(false);
      expect(Buffer.from(roh).includes(Buffer.from(inhalt))).toBe(false);
      await geheim().speichern(inhalt);
      expect(await vorbei(s3, name)).toEqual(roh);
      expect((await alle(geheim().auflisten())).filter((eintrag) => eintrag.name === name)).toHaveLength(1);
      expect(new Uint8Array(await geheim().laden(hash))).toEqual(inhalt);
      expect(await geheim().pruefen(hash)).toBe("ok");
    });

    it("listet nur die verschlüsselten Objekte, ohne Hash", async () => {
      const hash = await geheim().speichern(neuerInhalt());
      const liste = await alle(geheim().auflisten());
      expect(liste.find((eintrag) => eintrag.name === geheim().name(hash))).toMatchObject({ groesse: expect.any(Number) });
      expect(liste.every((eintrag) => eintrag.name.startsWith("enc/") && eintrag.sha256 === undefined)).toBe(true);
      expect(await geheim().nachsehen(geheim().name(hash))).toMatchObject({ name: geheim().name(hash) });
    });

    it("Angriff: ein verändertes Objekt meldet sich als beschädigt, nie mit falschem Inhalt", async () => {
      const hash = await geheim().speichern(neuerInhalt());
      const roh = (await vorbei(s3, geheim().name(hash))) as Uint8Array;
      roh[roh.length - 1] = (roh[roh.length - 1] ?? 0) ^ 1;
      await vorbei(s3, geheim().name(hash), roh);
      await expect(geheim().laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
      expect(await geheim().pruefen(hash)).toBe("beschädigt");
    });

    it("Angriff: das Objekt einer anderen Datei unter diesem Namen meldet sich als beschädigt", async () => {
      const a = await geheim().speichern(neuerInhalt());
      const b = await geheim().speichern(neuerInhalt());
      await vorbei(s3, geheim().name(b), await vorbei(s3, geheim().name(a)));
      await expect(geheim().laden(b)).rejects.toThrow(`Belegdatei ${b} ist beschädigt`);
    });

    it("mit einem anderen Schlüssel: dieselbe Meldung wie bei einer beschädigten Datei", async () => {
      const hash = await geheim().speichern(neuerInhalt());
      const anderer = testVerschluesselung();
      const fremd = objektspeicher({ ...s3, bezeichnung: "Belegdatei", verschluesselung: { ...anderer, name: schluessel.name } });
      await expect(fremd.laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
      expect(await fremd.pruefen(hash)).toBe("beschädigt");
    });

    it("Angriff: erneutes Speichern meldet keinen Erfolg, solange unter dem Namen ein fremdes Objekt liegt", async () => {
      const inhalt = neuerInhalt();
      const hash = await geheim().speichern(inhalt);
      const anderes = await geheim().speichern(neuerInhalt());
      await vorbei(s3, geheim().name(hash), await vorbei(s3, geheim().name(anderes)));
      const app = geheim();
      const gespeichert = await app.speichern(inhalt).catch(() => undefined);
      if (gespeichert) expect(new Uint8Array(await app.laden(hash))).toEqual(inhalt);
    });

    it("Angriff: auch verschlüsselt lassen sich Namen außerhalb von enc/<name> weder nachsehen noch entfernen", async () => {
      const klar = await speicher().speichern(neuerInhalt());
      const hash = await geheim().speichern(neuerInhalt());
      const anderer = objektspeicher({ ...s3, verschluesselung: testVerschluesselung(undefined, "t2") });
      const zweiter = anderer.name(sha256Of(neuerInhalt()));
      const hmac = geheim().name(hash).slice(-64);
      const fach = hmac.slice(0, 2);
      const falsche = [
        speicher().name(klar),
        `enc/../${speicher().name(klar)}`,
        "enc/",
        "enc/t1",
        "enc/t1//x",
        "enc/t1/authorized_keys",
        `enc/t1/fach/${hmac}`,
        `enc/t1/${hmac}`,
        `enc/t1/${fach === "00" ? "11" : "00"}/${hmac}`,
        `enc/t1/${fach}//${hmac}`,
        `enc/t1/${fach}/../${fach}/${hmac}`,
        `enc/${fach}/${hmac}`,
        `${geheim().name(hash)}.tmp`,
        zweiter,
        `enc/t1/../${zweiter.slice("enc/".length)}`,
        "gobd-kern-zugang",
      ];
      for (const name of falsche) {
        await expect(geheim().objektEntfernen(name), name).rejects.toThrow("Ungültiger Name");
        await expect(geheim().nachsehen(name), name).rejects.toThrow("Ungültiger Name");
      }
      expect(await speicher().pruefen(klar)).toBe("ok");
    });

    it("lehnt einen Namen oder eine Kennung aus der Verschlüsselung ab, die den Bucket verlassen oder ein Schema kreuzen könnten", async () => {
      for (const falsch of ["../ab", "a//b", "a/", "", "a b", "ä", "fach", "C".repeat(64), `ab/${"c".repeat(64)}`]) {
        const speicherMit = objektspeicher({ ...s3, verschluesselung: { ...schluessel, name: () => falsch } });
        await expect(speicherMit.speichern(neuerInhalt()), falsch).rejects.toThrow("Ungültiger Name");
      }
      for (const id of ["..", "a/b", "", "a b", "ä", "T1"]) {
        const speicherMit = objektspeicher({ ...s3, verschluesselung: { ...schluessel, id } });
        await expect(speicherMit.speichern(neuerInhalt()), id).rejects.toThrow("Ungültige Kennung");
      }
    });

    it("mit einem falschen Schlüssel (andere Kennung) meldet sich ein Objekt wie ein beschädigtes; unter dem eigenen fehlt ein fehlendes", async () => {
      const hash = await geheim().speichern(neuerInhalt());
      // Eine Kennung, unter der in diesem Bucket noch nichts liegt
      const falsch = objektspeicher({
        ...s3,
        bezeichnung: "Belegdatei",
        verschluesselung: testVerschluesselung(undefined, `f${randomBytes(6).toString("hex")}`),
      });
      const fehler = await falsch.laden(hash).then(
        () => undefined,
        (error: unknown) => error as Error & { code?: string },
      );
      expect(fehler?.message).toBe(`Belegdatei ${hash} ist beschädigt`);
      expect(fehler?.code).toBeUndefined();
      expect(await falsch.pruefen(hash)).toBe("beschädigt");
      const weg = sha256Of(neuerInhalt());
      expect(await geheim().pruefen(weg)).toBe("fehlt");
      await expect(geheim().laden(weg)).rejects.toMatchObject({ code: "ENOENT" });
    });

    it("unverschlüsselt fehlt ein fehlendes Objekt weiter, auch wenn im Bucket verschlüsselte liegen", async () => {
      await geheim().speichern(neuerInhalt());
      const weg = sha256Of(neuerInhalt());
      await expect(speicher().laden(weg)).rejects.toMatchObject({ code: "ENOENT" });
      expect(await speicher().pruefen(weg)).toBe("fehlt");
    });

    it("trennt die Schlüssel: Objekte eines anderen listet, sieht und entfernt dieser Speicher nicht", async () => {
      const anderer = objektspeicher({ ...s3, verschluesselung: testVerschluesselung(undefined, "t2") });
      const fremd = await anderer.speichern(neuerInhalt());
      const eigen = await geheim().speichern(neuerInhalt());
      const liste = await alle(geheim().auflisten());
      expect(liste.some((eintrag) => eintrag.name === geheim().name(eigen))).toBe(true);
      expect(liste.every((eintrag) => eintrag.name.startsWith("enc/t1/"))).toBe(true);
      await expect(geheim().objektEntfernen(anderer.name(fremd))).rejects.toThrow("Ungültiger Name");
      await expect(geheim().nachsehen(anderer.name(fremd))).rejects.toThrow("Ungültiger Name");
      expect(await anderer.pruefen(fremd)).toBe("ok");
    });
  });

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
  });
});
