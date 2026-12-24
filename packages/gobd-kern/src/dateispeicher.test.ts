import { mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Dateispeicher, dateispeicher, type Speichereintrag, sha256Of } from "./dateispeicher.ts";
import { pruefeErneutesSpeichern, wege } from "./testing/erneut-speichern.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gobd-kern-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const inhalt = new TextEncoder().encode("Rechnung 2026-001 über 119,00 €");

async function alle(eintraege: AsyncIterable<Speichereintrag>): Promise<Speichereintrag[]> {
  const liste: Speichereintrag[] = [];
  for await (const eintrag of eintraege) liste.push(eintrag);
  return liste;
}

describe("dateispeicher", () => {
  it("legt die Datei unter ihrem SHA-256 in einem Ordner mit den ersten zwei Zeichen ab", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = await speicher.speichern(inhalt);
    expect(hash).toBe(sha256Of(inhalt));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(speicher.pfad(hash)).toBe(join(dir, hash.slice(0, 2), hash));
    expect(new Uint8Array(await readFile(speicher.pfad(hash)))).toEqual(inhalt);
  });

  it("liefert für gleichen Inhalt denselben Hash und lässt die vorhandene Datei liegen", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const a = await speicher.speichern(inhalt);
    const b = await speicher.speichern(new Uint8Array(inhalt));
    expect(b).toBe(a);
    expect(new Uint8Array(await speicher.laden(a))).toEqual(inhalt);
  });

  it.each(wege)("$weg erneuert die letzte Änderung einer schon liegenden Datei, ohne sie neu zu schreiben", async ({ erneut }) => {
    await pruefeErneutesSpeichern(dateispeicher({ verzeichnis: () => dir }), inhalt, erneut);
  });

  // Als root darf man die Zeit jeder Datei setzen, und Windows kennt den Fall nicht
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "wirft, wenn sich die letzte Änderung einer schon liegenden Datei nicht setzen lässt",
    async () => {
      // Gehört root; eine bestimmte Zeit setzt nur der Besitzer (utimensat(2), ERRORS: EPERM)
      const fremd = "/etc/hosts";
      const bytes = await readFile(fremd);
      const speicher = dateispeicher({ verzeichnis: () => dir });
      const pfad = speicher.pfad(sha256Of(bytes));
      await mkdir(dirname(pfad), { recursive: true });
      await symlink(fremd, pfad);
      await expect(speicher.speichern(bytes)).rejects.toMatchObject({ code: "EPERM" });
    },
  );

  it("meldet eine veränderte Datei beim Lesen als beschädigt, mit der Bezeichnung des Aufrufers", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei" });
    const hash = await speicher.speichern(inhalt);
    await writeFile(speicher.pfad(hash), "verändert");
    await expect(speicher.laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
  });

  it("ersetzt eine beschädigte Datei beim erneuten Speichern durch das Original", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = await speicher.speichern(inhalt);
    await writeFile(speicher.pfad(hash), "");
    await speicher.speichern(inhalt);
    expect(new Uint8Array(await speicher.laden(hash))).toEqual(inhalt);
  });

  it("lehnt einen Hash ab, der kein SHA-256 in Kleinbuchstaben ist, damit kein Pfad aus dem Speicher führt", () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    expect(() => speicher.pfad("../../etc/passwd")).toThrow("Ungültiger Hash");
    expect(() => speicher.pfad("A".repeat(64))).toThrow("Ungültiger Hash");
  });

  it("entfernt eine Datei; eine fehlende Datei ist kein Fehler", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = await speicher.speichern(inhalt);
    await speicher.entfernen(hash);
    await expect(speicher.laden(hash)).rejects.toThrow();
    await expect(speicher.entfernen(hash)).resolves.toBeUndefined();
  });

  it("prüft eine Datei gegen ihren Hash: vorhanden und unverändert, beschädigt oder fehlend", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = await speicher.speichern(inhalt);
    expect(await speicher.pruefen(hash)).toBe("ok");
    await writeFile(speicher.pfad(hash), "verändert");
    expect(await speicher.pruefen(hash)).toBe("beschädigt");
    await rm(speicher.pfad(hash));
    expect(await speicher.pruefen(hash)).toBe("fehlt");
  });

  it("prüft auch Dateien, die größer sind als ein Lesepuffer", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const gross = new Uint8Array(3 * 1024 * 1024).map((_, i) => i % 251);
    const hash = await speicher.speichern(gross);
    expect(await speicher.pruefen(hash)).toBe("ok");
  });

  it("meldet beim Prüfen andere Lesefehler als einen fehlenden Eintrag als Fehler", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = sha256Of(inhalt);
    await mkdir(speicher.pfad(hash), { recursive: true });
    await expect(speicher.pruefen(hash)).rejects.toThrow();
  });

  it("liest das Verzeichnis erst beim Zugriff", async () => {
    let wurzel = join(dir, "erst");
    const speicher = dateispeicher({ verzeichnis: () => wurzel });
    wurzel = join(dir, "dann");
    const hash = await speicher.speichern(inhalt);
    expect(speicher.pfad(hash).startsWith(join(dir, "dann"))).toBe(true);
  });
});

describe("pruefenAlle", () => {
  async function bestand() {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const heil = await speicher.speichern(new TextEncoder().encode("heil"));
    const veraendert = await speicher.speichern(new TextEncoder().encode("verändert"));
    await writeFile(speicher.pfad(veraendert), "anders");
    const fehlt = await speicher.speichern(new TextEncoder().encode("fehlt"));
    await rm(speicher.pfad(fehlt));
    return { speicher, heil, veraendert, fehlt };
  }

  it("prüft alle Dateien nacheinander und nennt die Befunde in der Reihenfolge der Hashes", async () => {
    const { speicher, heil, veraendert, fehlt } = await bestand();
    expect(await speicher.pruefenAlle([fehlt, heil, veraendert])).toEqual({
      dateien: 3,
      befundAnzahl: 2,
      befunde: [
        { sha256: fehlt, befund: "fehlt" },
        { sha256: veraendert, befund: "beschädigt" },
      ],
    });
  });

  it("zählt alle Befunde, gibt aber nur die ersten maxBefunde einzeln zurück", async () => {
    const { speicher, heil, veraendert, fehlt } = await bestand();
    const ergebnis = await speicher.pruefenAlle([heil, veraendert, fehlt], { maxBefunde: 1 });
    expect(ergebnis).toEqual({ dateien: 3, befundAnzahl: 2, befunde: [{ sha256: veraendert, befund: "beschädigt" }] });
  });

  it("meldet eine fehlende Datei nicht, die laut nochGenutzt niemand mehr braucht, und fragt nur bei fehlenden nach", async () => {
    const { speicher, heil, veraendert, fehlt } = await bestand();
    const gefragt: string[] = [];
    const nochGenutzt = async (sha256: string) => {
      gefragt.push(sha256);
      return false;
    };
    const ergebnis = await speicher.pruefenAlle([heil, veraendert, fehlt], { nochGenutzt });
    expect(ergebnis).toEqual({ dateien: 3, befundAnzahl: 1, befunde: [{ sha256: veraendert, befund: "beschädigt" }] });
    expect(gefragt).toEqual([fehlt]);
  });

  it("meldet eine Datei, die sich nicht lesen lässt, mit Ursache und prüft die übrigen weiter", async () => {
    const { speicher, heil, fehlt } = await bestand();
    const gesperrt = sha256Of(new TextEncoder().encode("gesperrt"));
    await mkdir(speicher.pfad(gesperrt), { recursive: true });
    const ergebnis = await speicher.pruefenAlle([gesperrt, heil, fehlt]);
    expect(ergebnis).toEqual({
      dateien: 3,
      befundAnzahl: 2,
      befunde: [
        { sha256: gesperrt, befund: "nicht lesbar", ursache: "EISDIR" },
        { sha256: fehlt, befund: "fehlt" },
      ],
    });
  });

  it("nimmt jede Folge von Hashes, auch die Schlüssel einer Map", async () => {
    const { speicher, heil, fehlt } = await bestand();
    const verweise = new Map([
      [heil, "a.pdf"],
      [fehlt, "b.pdf"],
    ]);
    expect(await speicher.pruefenAlle(verweise.keys())).toMatchObject({ dateien: 2, befundAnzahl: 1 });
  });
});

describe("Schnittstelle Dateispeicher", () => {
  it("bleibt für eine eigene Umsetzung ohne auflisten und restEntfernen erfüllbar (prüft tsc)", () => {
    const { pfad, speichern, laden, pruefen, pruefenAlle, entfernen } = dateispeicher({ verzeichnis: () => dir });
    // Stand einer App, die den Speicher selbst umsetzt (etwa für S3): Sie muss ohne Änderung weiter durch die Typprüfung
    const eigene: Dateispeicher = { pfad, speichern, laden, pruefen, pruefenAlle, entfernen };
    expect(Object.keys(eigene)).toHaveLength(6);
  });
});

describe("auflisten", () => {
  const damals = new Date("2026-03-01T08:00:00Z");

  /** Rest, wie ihn `speichern` nach einem Abbruch vor dem Umbenennen hinterlässt */
  async function rest(sha256: string, wert = "halb") {
    const name = `${sha256}.0123456789ab.tmp`;
    await mkdir(join(dir, sha256.slice(0, 2)), { recursive: true });
    await writeFile(join(dir, sha256.slice(0, 2), name), wert);
    return name;
  }

  it("liefert jede Datei mit SHA-256, Größe und letzter Änderung und Reste gesondert mit Name", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const a = await speicher.speichern(inhalt);
    const b = await speicher.speichern(new TextEncoder().encode("zweite"));
    await utimes(speicher.pfad(a), damals, damals);
    const name = await rest(sha256Of(new TextEncoder().encode("abgebrochen")));
    await utimes(join(dir, name.slice(0, 2), name), damals, damals);

    const liste = await alle(speicher.auflisten());
    expect(liste).toHaveLength(3);
    expect(liste).toEqual(
      expect.arrayContaining([
        { art: "datei", sha256: a, groesse: inhalt.byteLength, geaendert: damals },
        { art: "datei", sha256: b, groesse: 6, geaendert: expect.any(Date) },
        { art: "rest", name, groesse: 4, geaendert: damals },
      ]),
    );
  });

  it("übergeht fremde Einträge in der Wurzel und Unbekanntes in den Ordnern der Hashes", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = await speicher.speichern(inhalt);
    const praefix = hash.slice(0, 2);
    const ordner = join(dir, praefix);
    const fremd = sha256Of(new TextEncoder().encode("fremd"));
    await mkdir(join(dir, "vorlagen", praefix), { recursive: true });
    await writeFile(join(dir, "vorlagen", praefix, hash), "Vorlage");
    await writeFile(join(dir, hash), "in der Wurzel");
    await writeFile(join(dir, "ee"), "Datei mit dem Namen eines Ordners");
    for (const anderer of [hash.slice(0, 1), hash.slice(0, 3)]) {
      await mkdir(join(dir, anderer));
      await writeFile(join(dir, anderer, hash), "Ordner mit anderer Länge");
    }
    await mkdir(join(dir, "AB"));
    await writeFile(join(dir, "AB", `AB${"0".repeat(62)}`), "Großbuchstaben");
    await mkdir(join(dir, "zz"));
    await writeFile(join(dir, "zz", `zz${hash.slice(2)}`), "kein Hex");
    await writeFile(join(ordner, "notiz.txt"), "fremd");
    // Nur die Großschreibung zu ändern würde auf manchen Dateisystemen die gespeicherte Datei überschreiben.
    await writeFile(join(ordner, `${praefix}${"A".repeat(62)}`), "Großbuchstaben");
    await writeFile(join(ordner, `${hash}.tmp`), "anderes Muster");
    await writeFile(join(ordner, fremd), "Name aus einem anderen Ordner");
    await mkdir(join(ordner, `${praefix}${"0".repeat(62)}`));
    await symlink(speicher.pfad(hash), join(ordner, `${praefix}${"1".repeat(62)}`));

    expect(await alle(speicher.auflisten())).toEqual([{ art: "datei", sha256: hash, groesse: inhalt.byteLength, geaendert: expect.any(Date) }]);
  });

  it("Angriff: ein Ordner des Speichers als Verknüpfung nach außen bringt keine fremden Dateien in die Liste", async () => {
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "speicher") });
    const hash = await speicher.speichern(inhalt);
    const aussen = join(dir, "aussen");
    const fremd = `cd${"7".repeat(62)}`;
    await mkdir(aussen);
    await writeFile(join(aussen, fremd), "außerhalb");
    await writeFile(join(aussen, `${fremd}.0123456789ab.tmp`), "außerhalb");
    await symlink(aussen, join(dir, "speicher", "cd"));

    expect(await alle(speicher.auflisten())).toEqual([{ art: "datei", sha256: hash, groesse: inhalt.byteLength, geaendert: expect.any(Date) }]);
  });

  it("liefert für einen Speicher, den es noch nicht gibt, nichts", async () => {
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "noch-nicht-angelegt") });
    expect(await alle(speicher.auflisten())).toEqual([]);
  });

  it("liefert die Einträge einzeln und lässt sich vorzeitig beenden", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    for (const text of ["eins", "zwei", "drei"]) await speicher.speichern(new TextEncoder().encode(text));
    const iterator = speicher.auflisten()[Symbol.asyncIterator]();
    expect((await iterator.next()).value).toMatchObject({ art: "datei" });
    await expect(iterator.return?.()).resolves.toMatchObject({ done: true });
  });

  it("nimmt Dateien und Ordner, die während des Laufs verschwinden, ohne Fehler aus der Liste", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const ordner = join(dir, "ab");
    await mkdir(ordner);
    const hashes = ["1", "2", "3"].map((z) => `ab${z.repeat(62)}`);
    for (const hash of hashes) await writeFile(join(ordner, hash), hash);
    await mkdir(join(dir, "cd"));
    await writeFile(join(dir, "cd", `cd${"4".repeat(62)}`), "anderer Ordner");

    const liste: Speichereintrag[] = [];
    for await (const eintrag of speicher.auflisten()) {
      liste.push(eintrag);
      if (liste.length === 1) {
        await rm(join(dir, "cd"), { recursive: true });
        for (const hash of hashes) await rm(join(ordner, hash), { force: true });
      }
    }
    expect(liste).toHaveLength(1);
  });
});

describe("restEntfernen", () => {
  it("entfernt einen Rest; ein fehlender Rest ist kein Fehler", async () => {
    const speicher = dateispeicher({ verzeichnis: () => dir });
    const hash = sha256Of(inhalt);
    const name = `${hash}.a1b2c3d4e5f6.tmp`;
    await mkdir(join(dir, hash.slice(0, 2)));
    await writeFile(join(dir, hash.slice(0, 2), name), "halb");
    await speicher.restEntfernen(name);
    expect(await alle(speicher.auflisten())).toEqual([]);
    await expect(speicher.restEntfernen(name)).resolves.toBeUndefined();
  });

  it("Angriff: ein Name mit Pfad oder der Name einer gespeicherten Datei entfernt nichts außerhalb der Reste", async () => {
    const speicher = dateispeicher({ verzeichnis: () => join(dir, "speicher") });
    const hash = await speicher.speichern(inhalt);
    const rest = `${hash}.a1b2c3d4e5f6.tmp`;
    await writeFile(join(dir, "geheim.tmp"), "außerhalb");
    for (const name of [
      hash,
      `../${rest}`,
      `${hash.slice(0, 2)}/${rest}`,
      `${rest}/../../../geheim.tmp`,
      "../../geheim.tmp",
      join(dir, "geheim.tmp"),
      rest.toUpperCase(),
      `${hash}.a1b2c3d4e5f.tmp`,
      `${hash}.a1b2c3d4e5f6.tmp\n`,
      "",
    ]) {
      await expect(speicher.restEntfernen(name), name).rejects.toThrow("Ungültiger Name eines Rests");
    }
    expect(new Uint8Array(await speicher.laden(hash))).toEqual(inhalt);
    expect(await readFile(join(dir, "geheim.tmp"), "utf8")).toBe("außerhalb");
  });
});
