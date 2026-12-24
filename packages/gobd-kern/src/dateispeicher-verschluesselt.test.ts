import { chmod, copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, type Speichereintrag, sha256Of } from "./dateispeicher.ts";
import { pruefeErneutesSpeichern, wege } from "./testing/erneut-speichern.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gobd-kern-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const text = (wert: string) => new TextEncoder().encode(wert);
const inhalt = text("Rechnung 2026-001 an Erika Mustermann über 119,00 €");

async function alle(eintraege: AsyncIterable<Speichereintrag>): Promise<Speichereintrag[]> {
  const liste: Speichereintrag[] = [];
  for await (const eintrag of eintraege) liste.push(eintrag);
  return liste;
}

/** Alle Dateien unter einem Ordner, relativ dazu */
async function dateienUnter(ordner: string): Promise<string[]> {
  const namen = await readdir(ordner, { recursive: true });
  const dateien: string[] = [];
  for (const name of namen) if ((await lstat(join(ordner, name))).isFile()) dateien.push(name);
  return dateien;
}

/** Legt eine Datei samt Ordnern an */
async function ablegen(pfad: string, wert: string | Uint8Array) {
  await mkdir(dirname(pfad), { recursive: true });
  await writeFile(pfad, wert);
}

const schluessel = testVerschluesselung();
const schluessel2 = testVerschluesselung(undefined, "t2");
const speicher = () => dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei", verschluesselung: schluessel });
const zweiter = () => dateispeicher({ verzeichnis: () => dir, verschluesselung: schluessel2 });
const klar = () => dateispeicher({ verzeichnis: () => dir });
/** Verschlüsselt wie unverschlüsselt: ein Ordner aus den ersten zwei Zeichen des Namens */
const SCHEMA = /^enc\/t1\/([0-9a-f]{2})\/\1[0-9a-f]{62}$/;
/** Ein Ordner aus zwei Hex-Zeichen, der nicht zu `praefix` passt */
const anderer = (praefix: string) => (praefix === "00" ? "11" : "00");

describe("dateispeicher mit Verschlüsselung", () => {
  it("legt jede Datei verschlüsselt unter enc/<id>/ab/<name> ab, in Ordnern wie unverschlüsselt: kein Klartext, kein Hash im Namen", async () => {
    const inhalte = [inhalt, text("Quittung 12,50 €"), text("")];
    const hashes: string[] = [];
    for (const einer of inhalte) hashes.push(await speicher().speichern(einer));
    const [hash] = hashes as [string];
    expect(speicher().name(hash)).toMatch(SCHEMA);
    expect(speicher().pfad(hash)).toBe(join(dir, ...speicher().name(hash).split("/")));

    const dateien = await dateienUnter(dir);
    expect(dateien).toHaveLength(3);
    for (const datei of dateien) {
      const roh = await readFile(join(dir, datei));
      expect(roh.includes(Buffer.from("Erika"))).toBe(false);
      for (const einer of inhalte) if (einer.length) expect(roh.includes(Buffer.from(einer))).toBe(false);
      for (const einer of hashes) expect(datei).not.toContain(einer);
    }
    for (const [i, einer] of inhalte.entries()) {
      expect(new Uint8Array(await speicher().laden(hashes[i] as string))).toEqual(einer);
      expect(await speicher().pruefen(hashes[i] as string)).toBe("ok");
    }
  });

  it.each(wege)("$weg erneuert die letzte Änderung einer schon liegenden Datei, ohne sie neu zu schreiben", async ({ erneut }) => {
    await pruefeErneutesSpeichern(speicher(), inhalt, erneut);
  });

  it("lässt den Inhalt einer unbeschädigten Datei beim erneuten Speichern, wie er ist; gleicher Inhalt bleibt eine Datei", async () => {
    const hash = await speicher().speichern(inhalt);
    const vorher = await readFile(speicher().pfad(hash));
    expect(await speicher().speichern(new Uint8Array(inhalt))).toBe(hash);
    expect(await readFile(speicher().pfad(hash))).toEqual(vorher);
    expect(await dateienUnter(dir)).toHaveLength(1);
  });

  it("Angriff: eine veränderte Datei meldet sich als beschädigt, nie mit falschem Inhalt", async () => {
    const hash = await speicher().speichern(inhalt);
    const roh = await readFile(speicher().pfad(hash));
    roh[roh.length - 1] = (roh[roh.length - 1] ?? 0) ^ 1;
    await writeFile(speicher().pfad(hash), roh);
    await expect(speicher().laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
    expect(await speicher().pruefen(hash)).toBe("beschädigt");
  });

  it("Angriff: die Datei einer anderen Datei unter diesem Namen meldet sich als beschädigt", async () => {
    const a = await speicher().speichern(inhalt);
    const b = await speicher().speichern(text("zweite"));
    await copyFile(speicher().pfad(a), speicher().pfad(b));
    await expect(speicher().laden(b)).rejects.toThrow(`Belegdatei ${b} ist beschädigt`);
    expect(await speicher().pruefen(b)).toBe("beschädigt");
  });

  it("mit einem anderen Schlüssel unter derselben Kennung und denselben Namen: dieselbe Meldung wie bei einer beschädigten Datei", async () => {
    const hash = await speicher().speichern(inhalt);
    const fremd = dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei", verschluesselung: { ...testVerschluesselung(), name: schluessel.name } });
    await expect(fremd.laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
    expect(await fremd.pruefen(hash)).toBe("beschädigt");
  });

  it("mit einem falschen Schlüssel (andere Kennung, andere Namen) meldet sich jede Datei wie eine beschädigte, nicht als fehlend", async () => {
    const hash = await speicher().speichern(inhalt);
    const anderes = await speicher().speichern(text("zweite"));
    const falsch = dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei", verschluesselung: testVerschluesselung(undefined, "t9") });
    const fehler = await falsch.laden(hash).then(
      () => undefined,
      (error: unknown) => error as NodeJS.ErrnoException,
    );
    expect(fehler?.message).toBe(`Belegdatei ${hash} ist beschädigt`);
    expect(fehler?.code).toBeUndefined();
    expect(await falsch.pruefen(hash)).toBe("beschädigt");
    expect(await falsch.pruefenAlle([hash, anderes])).toEqual({
      dateien: 2,
      befundAnzahl: 2,
      befunde: [
        { sha256: hash, befund: "beschädigt" },
        { sha256: anderes, befund: "beschädigt" },
      ],
    });
  });

  it("eine Datei, die unter dem eigenen Schlüssel fehlt, fehlt: im leeren Speicher, neben unverschlüsselten und halb umgeschlüsselt", async () => {
    const weg = sha256Of(text("nie gespeichert"));
    const fehlt = async () => {
      expect(await speicher().pruefen(weg)).toBe("fehlt");
      await expect(speicher().laden(weg)).rejects.toMatchObject({ code: "ENOENT" });
    };
    await fehlt();
    await klar().speichern(text("unverschlüsselt"));
    await fehlt();
    // Unter dem eigenen und einem anderen Schlüssel, wie mitten im Wechsel des Schlüssels
    await zweiter().speichern(text("alter Schlüssel"));
    await speicher().speichern(inhalt);
    await fehlt();
  });

  // Als root liest jeder Ordner; dann lässt sich der Fall nicht herbeiführen. In der CI läuft der Test nicht als root.
  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
    "liegt unter dem eigenen Schlüssel eine Datei, fehlt eine fehlende, ohne die Ordner anderer Schlüssel oder unverschlüsselte zu lesen",
    async () => {
      await speicher().speichern(inhalt);
      await zweiter().speichern(text("alter Schlüssel"));
      const klarerHash = await klar().speichern(text("unverschlüsselt"));
      const gesperrt = [join(dir, "enc", "t2"), join(dir, klarerHash.slice(0, 2))];
      for (const ordner of gesperrt) await chmod(ordner, 0o000);
      try {
        const weg = sha256Of(text("nie gespeichert"));
        expect(await speicher().pruefen(weg)).toBe("fehlt");
        await expect(speicher().laden(weg)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        for (const ordner of gesperrt) await chmod(ordner, 0o750);
      }
    },
  );

  it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
    "lässt sich ein Ordner unter enc nicht lesen, bleibt es bei „fehlt“ und ENOENT, auch mit einem falschen Schlüssel",
    async () => {
      const hash = await speicher().speichern(inhalt);
      const falsch = dateispeicher({ verzeichnis: () => dir, verschluesselung: testVerschluesselung(undefined, "t9") });
      await chmod(join(dir, "enc", "t1"), 0o000);
      try {
        expect(await falsch.pruefen(hash)).toBe("fehlt");
        await expect(falsch.laden(hash)).rejects.toMatchObject({ code: "ENOENT" });
      } finally {
        await chmod(join(dir, "enc", "t1"), 0o750);
      }
    },
  );

  it("ein Rest unter der Kennung des falschen Schlüssels ist keine Datei: eine fehlende meldet sich weiter wie eine beschädigte", async () => {
    const hash = await speicher().speichern(inhalt);
    const falsch = dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei", verschluesselung: testVerschluesselung(undefined, "t9") });
    // Ein speichern mit dem falschen Schlüssel brach zwischen Schreiben und Umbenennen ab (etwa Platte voll)
    await ablegen(join(dir, ...`${falsch.name(sha256Of(text("Upload")))}.0123456789ab.tmp`.split("/")), "halb");
    expect(await falsch.pruefen(hash)).toBe("beschädigt");
    await expect(falsch.laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
  });

  it("mit einem falschen Schlüssel bleibt ein anderer Lesefehler als ein fehlender Name ein Fehler", async () => {
    const hash = await speicher().speichern(inhalt);
    const falsch = dateispeicher({ verzeichnis: () => dir, verschluesselung: testVerschluesselung(undefined, "t9") });
    // Unter dem Namen der Datei liegt beim falschen Schlüssel ein Ordner: keine Datei für inhalt, readFile wirft EISDIR
    await mkdir(falsch.pfad(hash), { recursive: true });
    expect((await falsch.inhalt()).verschluesselt).toEqual(["t1"]);
    await expect(falsch.laden(hash)).rejects.toMatchObject({ code: "EISDIR" });
    await expect(falsch.pruefen(hash)).rejects.toMatchObject({ code: "EISDIR" });
  });

  it("ersetzt eine beschädigte oder fremde Datei beim erneuten Speichern durch das Original", async () => {
    const hash = await speicher().speichern(inhalt);
    await writeFile(speicher().pfad(hash), "");
    await speicher().speichern(inhalt);
    expect(new Uint8Array(await speicher().laden(hash))).toEqual(inhalt);
    const anderes = await speicher().speichern(text("andere Datei"));
    await copyFile(speicher().pfad(anderes), speicher().pfad(hash));
    await speicher().speichern(inhalt);
    expect(new Uint8Array(await speicher().laden(hash))).toEqual(inhalt);
  });

  it("meldet eine fehlende Datei wie unverschlüsselt (ENOENT, „fehlt“) und prüft alle Dateien", async () => {
    const gut = await speicher().speichern(inhalt);
    const kaputt = await speicher().speichern(text("kaputt"));
    await writeFile(speicher().pfad(kaputt), "anders");
    const weg = sha256Of(text("nie gespeichert"));
    await expect(speicher().laden(weg)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await speicher().pruefen(weg)).toBe("fehlt");
    expect(await speicher().pruefenAlle([gut, kaputt, weg])).toEqual({
      dateien: 3,
      befundAnzahl: 2,
      befunde: [
        { sha256: kaputt, befund: "beschädigt" },
        { sha256: weg, befund: "fehlt" },
      ],
    });
  });

  it("entfernt eine Datei; eine fehlende zu entfernen ist kein Fehler", async () => {
    const hash = await speicher().speichern(inhalt);
    await speicher().entfernen(hash);
    expect(await speicher().pruefen(hash)).toBe("fehlt");
    await expect(speicher().entfernen(hash)).resolves.toBeUndefined();
  });

  it("Angriff: eine Kennung oder ein Name aus der Verschlüsselung, die den Speicher verlassen könnten, werden abgelehnt", async () => {
    for (const id of ["..", ".", "a/b", "", "a b", "ä", "t1\n", "T1"]) {
      const mit = dateispeicher({ verzeichnis: () => join(dir, "speicher"), verschluesselung: { ...schluessel, id } });
      await expect(mit.speichern(inhalt), id).rejects.toThrow("Ungültige Kennung");
    }
    const hex = "c".repeat(64);
    for (const name of [
      "../ab",
      "a//b",
      "a/",
      "/a",
      "",
      "a b",
      "ä",
      "a.b",
      "a\n",
      "fach",
      hex.toUpperCase(),
      hex.slice(1),
      `${hex}0`,
      `ab/${hex}`,
      `${hex}\n`,
    ]) {
      const mit = dateispeicher({ verzeichnis: () => join(dir, "speicher"), verschluesselung: { ...schluessel, name: () => name } });
      await expect(mit.speichern(inhalt), name).rejects.toThrow("Ungültiger Name");
    }
    expect(await readdir(dir)).toEqual([]);
  });
});

describe("auflisten und entfernen, verschlüsselt", () => {
  const damals = new Date("2026-03-01T08:00:00Z");

  it("liefert jede Datei des Schlüssels mit Name, Größe und letzter Änderung und Reste gesondert", async () => {
    const hash = await speicher().speichern(inhalt);
    await utimes(speicher().pfad(hash), damals, damals);
    const rest = `${speicher().name(sha256Of(text("abgebrochen")))}.0123456789ab.tmp`;
    await ablegen(join(dir, ...rest.split("/")), "halb");

    const liste = await alle(speicher().auflisten());
    expect(liste).toHaveLength(2);
    expect(liste).toEqual(
      expect.arrayContaining([
        { art: "verschluesselt", name: speicher().name(hash), groesse: (await stat(speicher().pfad(hash))).size, geaendert: damals },
        { art: "rest", name: rest, groesse: 4, geaendert: expect.any(Date) },
      ]),
    );
  });

  it("entfernt eine Datei und einen Rest unter ihrem Namen; fehlende sind kein Fehler", async () => {
    const hash = await speicher().speichern(inhalt);
    const rest = `${speicher().name(hash)}.0123456789ab.tmp`;
    await writeFile(join(dir, ...rest.split("/")), "halb");
    await speicher().restEntfernen(rest);
    expect(await alle(speicher().auflisten())).toEqual([expect.objectContaining({ art: "verschluesselt" })]);
    await speicher().dateiEntfernen(speicher().name(hash));
    expect(await speicher().pruefen(hash)).toBe("fehlt");
    await expect(speicher().dateiEntfernen(speicher().name(hash))).resolves.toBeUndefined();
    await expect(speicher().restEntfernen(rest)).resolves.toBeUndefined();
  });

  it("übergeht Unverschlüsseltes, Fremdes und die Dateien anderer Schlüssel", async () => {
    await klar().speichern(text("klar"));
    await zweiter().speichern(text("anderer Schlüssel"));
    const hash = await speicher().speichern(inhalt);
    const ordner = dirname(speicher().pfad(hash));
    await ablegen(join(dir, "vorlagen", "rechnung.typ"), "Vorlage");
    await ablegen(join(dir, "teil-uploads", "u1", "teil-0"), "Teil");
    await writeFile(join(dir, "enc", "ohne-kennung"), "fremd");
    await ablegen(join(dir, "enc", "a b", "x"), "Kennung mit Leerzeichen");
    await writeFile(join(ordner, ".DS_Store"), "fremd");
    await writeFile(join(ordner, "ä"), "fremd");
    await writeFile(join(ordner, `${speicher().name(hash).slice(-64)}.tmp`), "anderes Muster");
    await ablegen(join(ordner, "a.b", "x"), "Ordner mit Punkt");
    // Unterordner, auch mit Namen wie aus `name`, und Namen anderer Form gehören nicht zum Schema
    await ablegen(join(ordner, "cd", "c".repeat(64)), "Unterordner");
    await writeFile(join(ordner, "authorized_keys"), "anderer Name");
    await symlink(speicher().pfad(hash), join(ordner, "verknuepfung"));
    // Unter enc/<id>/ nur Ordner aus zwei Hex-Zeichen und darin nur Namen, die zum Ordner passen
    const hmac = speicher().name(hash).slice(-64);
    const kennung = join(dir, "enc", "t1");
    await writeFile(join(kennung, hmac), await readFile(speicher().pfad(hash)));
    await ablegen(join(kennung, anderer(hmac.slice(0, 2)), hmac), await readFile(speicher().pfad(hash)));
    await ablegen(join(kennung, "fach", hmac), "Ordner anderer Form");
    await writeFile(join(kennung, "authorized_keys"), "anderer Name");
    const verlegt = hmac.startsWith("22") ? "33" : "22";
    await ablegen(join(dir, "verlegt", `${verlegt}${hmac.slice(2)}`), "hinter einer Verknüpfung");
    await symlink(join(dir, "verlegt"), join(kennung, verlegt));

    expect(await alle(speicher().auflisten())).toEqual([
      { art: "verschluesselt", name: speicher().name(hash), groesse: expect.any(Number), geaendert: expect.any(Date) },
    ]);
    expect((await alle(klar().auflisten())).map((eintrag) => eintrag.art)).toEqual(["datei"]);
  });

  it("Angriff: eine Verknüpfung unter enc nach außen bringt keine fremden Dateien in die Liste oder den Inhalt", async () => {
    const aussen = join(dir, "aussen");
    await ablegen(join(aussen, "t1", "a".repeat(64)), "außerhalb");
    await ablegen(join(aussen, "b".repeat(64)), "außerhalb");
    const faelle: [string, string, string][] = [
      ["enc", aussen, "s1"],
      [join("enc", "t1"), aussen, "s2"],
      [join("enc", "t1", "unter"), aussen, "s3"],
      [join("enc", "t1", "bb"), aussen, "s4"],
    ];
    for (const [wo, ziel, wurzelName] of faelle) {
      const wurzel = join(dir, wurzelName);
      await mkdir(dirname(join(wurzel, wo)), { recursive: true });
      await symlink(ziel, join(wurzel, wo));
      const mit = dateispeicher({ verzeichnis: () => wurzel, verschluesselung: schluessel });
      expect(await alle(mit.auflisten()), wo).toEqual([]);
      expect(await mit.inhalt(), wo).toEqual({ unverschluesselt: false, verschluesselt: [] });
    }
  });

  it("Angriff: Namen außerhalb des eigenen Schemas entfernen nichts", async () => {
    const hash = await speicher().speichern(inhalt);
    const name = speicher().name(hash);
    const fremd = await zweiter().speichern(text("anderer Schlüssel"));
    const klarHash = await klar().speichern(text("klar"));
    await writeFile(join(dir, "geheim"), "außerhalb");
    await writeFile(join(dir, "geheim.0123456789ab.tmp"), "außerhalb");
    const hmac = name.slice(-64);
    const fach = hmac.slice(0, 2);

    for (const falsch of [
      zweiter().name(fremd),
      klar().name(klarHash),
      klarHash,
      `enc/t1/../t2/${zweiter().name(fremd).slice("enc/t2/".length)}`,
      "enc/t1/../../geheim",
      "../geheim",
      join(dir, "geheim"),
      `/${name}`,
      `${name}/`,
      `${name}\n`,
      `enc/t1//${hmac}`,
      `enc/t1/${fach}//${hmac}`,
      `enc/t1/fach/${hmac}`,
      `enc/t1/${hmac}`,
      `enc/t1/${anderer(fach)}/${hmac}`,
      `enc/t1/${fach}/../${fach}/${hmac}`,
      `enc/t1/${fach}/authorized_keys`,
      "enc/t1/authorized_keys",
      `enc/t1/${fach}`,
      "enc/t1",
      "enc/",
      "",
      `${name}.0123456789ab.tmp`,
      name.toUpperCase(),
    ]) {
      await expect(speicher().dateiEntfernen(falsch), falsch).rejects.toThrow("Ungültiger Name einer Datei");
    }
    for (const falsch of [
      name,
      `${zweiter().name(fremd)}.0123456789ab.tmp`,
      `${klarHash}.0123456789ab.tmp`,
      "enc/t1/../../geheim.0123456789ab.tmp",
      "geheim.0123456789ab.tmp",
      `${name}.0123456789a.tmp`,
      `enc/t1/${hmac}.0123456789ab.tmp`,
      `${name}.0123456789ab.tmp\n`,
      `/${name}.0123456789ab.tmp`,
    ]) {
      await expect(speicher().restEntfernen(falsch), falsch).rejects.toThrow("Ungültiger Name eines Rests");
    }
    expect(await speicher().pruefen(hash)).toBe("ok");
    expect(await zweiter().pruefen(fremd)).toBe("ok");
    expect(await klar().pruefen(klarHash)).toBe("ok");
    expect(await readFile(join(dir, "geheim"), "utf8")).toBe("außerhalb");
    expect(await readFile(join(dir, "geheim.0123456789ab.tmp"), "utf8")).toBe("außerhalb");
  });

  it("Angriff: mit einer ungültigen Kennung entfernen dateiEntfernen und restEntfernen nichts außerhalb von enc/<id>/", async () => {
    const wurzel = join(dir, "speicher");
    const klarIn = dateispeicher({ verzeichnis: () => wurzel });
    const hash = await klarIn.speichern(text("unverschlüsselt"));
    const rest = `${hash}.0123456789ab.tmp`;
    await ablegen(join(wurzel, hash.slice(0, 2), rest), "halb");
    await ablegen(join(dir, "aussen"), "außerhalb des Speichers");

    const eineStufe = dateispeicher({ verzeichnis: () => wurzel, verschluesselung: { ...schluessel, id: ".." } });
    await expect(eineStufe.dateiEntfernen(`enc/../${klarIn.name(hash)}`)).rejects.toThrow("Ungültiger Name einer Datei");
    await expect(eineStufe.restEntfernen(`enc/../${hash.slice(0, 2)}/${rest}`)).rejects.toThrow("Ungültiger Name eines Rests");
    const zweiStufen = dateispeicher({ verzeichnis: () => wurzel, verschluesselung: { ...schluessel, id: "../.." } });
    await expect(zweiStufen.dateiEntfernen("enc/../../aussen")).rejects.toThrow("Ungültiger Name einer Datei");

    expect(await klarIn.pruefen(hash)).toBe("ok");
    expect(await readFile(join(wurzel, hash.slice(0, 2), rest), "utf8")).toBe("halb");
    expect(await readFile(join(dir, "aussen"), "utf8")).toBe("außerhalb des Speichers");
  });

  it("Angriff: mit einer ungültigen Kennung nennt auflisten keine Datei außerhalb von enc/<id>/, sondern wirft", async () => {
    await klar().speichern(text("unverschlüsselt"));
    await speicher().speichern(inhalt);
    const falsch = dateispeicher({ verzeichnis: () => dir, verschluesselung: { ...schluessel, id: ".." } });
    await expect(alle(falsch.auflisten())).rejects.toThrow("Ungültige Kennung");
  });

  it("unverschlüsselt heißt eine Datei wie im Bucket (ab/abcdef…), und nur solche Namen lassen sich entfernen", async () => {
    const hash = await klar().speichern(inhalt);
    expect(klar().name(hash)).toBe(`${hash.slice(0, 2)}/${hash}`);
    const verschluesselt = await speicher().speichern(text("verschlüsselt"));
    for (const falsch of [speicher().name(verschluesselt), hash, `${hash.slice(0, 2)}/../${hash.slice(0, 2)}/${hash}`]) {
      await expect(klar().dateiEntfernen(falsch), falsch).rejects.toThrow("Ungültiger Name einer Datei");
    }
    await klar().dateiEntfernen(klar().name(hash));
    expect(await klar().pruefen(hash)).toBe("fehlt");
    expect(await speicher().pruefen(verschluesselt)).toBe("ok");
  });
});

describe("inhalt", () => {
  it("sagt, ob unverschlüsselte Dateien liegen und unter welchen Schlüsseln verschlüsselte, gleich, wer fragt", async () => {
    expect(await klar().inhalt()).toEqual({ unverschluesselt: false, verschluesselt: [] });
    await ablegen(join(dir, "vorlagen", "rechnung.typ"), "Vorlage");
    await ablegen(join(dir, "teil-uploads", "u1", "teil-0"), "Teil");
    expect(await klar().inhalt()).toEqual({ unverschluesselt: false, verschluesselt: [] });
    const klarHash = await klar().speichern(text("klar"));
    expect(await klar().inhalt()).toEqual({ unverschluesselt: true, verschluesselt: [] });
    await zweiter().speichern(text("zweiter"));
    await speicher().speichern(inhalt);
    for (const wer of [klar(), speicher(), zweiter()]) {
      expect(await wer.inhalt()).toEqual({ unverschluesselt: true, verschluesselt: ["t1", "t2"] });
    }
    // Ein leerer Ordner, etwa nach dem Umstellen, ist kein Inhalt
    await klar().entfernen(klarHash);
    expect(await klar().inhalt()).toEqual({ unverschluesselt: false, verschluesselt: ["t1", "t2"] });
  });

  it("zählt Reste mit, denn auch sie enthalten Klartext oder Chiffrat", async () => {
    const hash = sha256Of(text("abgebrochen"));
    await ablegen(join(dir, hash.slice(0, 2), `${hash}.0123456789ab.tmp`), "halb");
    await ablegen(join(dir, "enc", "t3", "cc", `${"c".repeat(64)}.0123456789ab.tmp`), "halb");
    expect(await klar().inhalt()).toEqual({ unverschluesselt: true, verschluesselt: ["t3"] });
  });

  it("übergeht leere und fremde Ordner unter enc und Fremdes in den Ordnern der Hashes", async () => {
    await mkdir(join(dir, "enc", "t9"), { recursive: true });
    await ablegen(join(dir, "enc", "t8", "unter", "c".repeat(64)), "Unterordner");
    await ablegen(join(dir, "enc", "t7", ".DS_Store"), "fremd");
    await ablegen(join(dir, "enc", "t6", "c".repeat(64)), "ohne Ordner");
    await ablegen(join(dir, "enc", "t5", "dd", "c".repeat(64)), "passt nicht zum Ordner");
    await mkdir(join(dir, "enc", "t4", "cc"), { recursive: true });
    await ablegen(join(dir, "enc", "a b", "cc", "c".repeat(64)), "fremd");
    await ablegen(join(dir, "enc", "T1", "cc", "c".repeat(64)), "Kennung mit Großbuchstaben");
    await writeFile(join(dir, "enc", "ohne-kennung"), "fremd");
    await ablegen(join(dir, "ab", "notiz.txt"), "fremd");
    await mkdir(join(dir, "cd"));
    expect(await speicher().inhalt()).toEqual({ unverschluesselt: false, verschluesselt: [] });
  });
});
