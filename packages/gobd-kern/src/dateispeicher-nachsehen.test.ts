import { mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AuflistbarerDateispeicher, dateispeicher, type Speichereintrag, sha256Of } from "./dateispeicher.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gobd-kern-nachsehen-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const text = (wert: string) => new TextEncoder().encode(wert);
const damals = new Date("2026-03-01T08:00:00Z");
const schluessel = testVerschluesselung();
const speicher = (wurzel = dir) => dateispeicher({ verzeichnis: () => wurzel, bezeichnung: "Belegdatei", verschluesselung: schluessel });
const klar = (wurzel = dir) => dateispeicher({ verzeichnis: () => wurzel });

async function alle(eintraege: AsyncIterable<Speichereintrag>): Promise<Speichereintrag[]> {
  const liste: Speichereintrag[] = [];
  for await (const eintrag of eintraege) liste.push(eintrag);
  return liste;
}

/** Der Name, unter dem `nachsehen` einen Eintrag aus `auflisten` findet */
const nameVon = (wer: AuflistbarerDateispeicher, eintrag: Speichereintrag) => (eintrag.art === "datei" ? wer.name(eintrag.sha256) : eintrag.name);

/** Eine Datei und daneben einen Rest, wie ihn ein abgebrochenes zweites `speichern` hinterlässt, mit seinem Namen */
async function dateiUndRest(wer: AuflistbarerDateispeicher): Promise<{ hash: string; rest: string }> {
  const hash = await wer.speichern(text("Rechnung"));
  await utimes(wer.pfad(hash), damals, damals);
  await writeFile(`${wer.pfad(hash)}.0123456789ab.tmp`, "halb");
  const name = wer.name(hash);
  return { hash, rest: `${name.startsWith("enc/") ? name : hash}.0123456789ab.tmp` };
}

describe("nachsehen", () => {
  it("nennt eine Datei und einen Rest wie auflisten, unverschlüsselt und verschlüsselt", async () => {
    for (const [wer, art] of [
      [klar(), "datei"],
      [speicher(), "verschluesselt"],
    ] as const) {
      await dateiUndRest(wer);
      const liste = await alle(wer.auflisten());
      expect(liste.map((eintrag) => eintrag.art).sort()).toEqual([art, "rest"].sort());
      for (const eintrag of liste) expect(await wer.nachsehen(nameVon(wer, eintrag)), nameVon(wer, eintrag)).toEqual(eintrag);
    }
  });

  it("eine fehlende Datei, ein fehlender Rest, ein Ordner oder eine Verknüpfung unter dem Namen: undefined", async () => {
    for (const wer of [klar(), speicher()]) {
      const fehlt = wer.name(sha256Of(text("nie gespeichert")));
      expect(await wer.nachsehen(fehlt), fehlt).toBeUndefined();
      expect(await wer.nachsehen(`${fehlt}.0123456789ab.tmp`.replace(/^[0-9a-f]{2}\//, "")), "Rest").toBeUndefined();

      const ordner = wer.name(sha256Of(text("Ordner")));
      await mkdir(join(dir, ...ordner.split("/")), { recursive: true });
      expect(await wer.nachsehen(ordner), ordner).toBeUndefined();

      const hash = await wer.speichern(text("echt"));
      const verknuepft = wer.name(sha256Of(text("Verknüpfung")));
      await mkdir(dirname(join(dir, ...verknuepft.split("/"))), { recursive: true });
      await symlink(wer.pfad(hash), join(dir, ...verknuepft.split("/")));
      expect(await wer.nachsehen(verknuepft), verknuepft).toBeUndefined();
    }
  });

  it("Angriff: ein Ordner auf dem Weg, gegen eine Verknüpfung auf seinen eigenen Inhalt getauscht, ergibt undefined", async () => {
    const faelle: [string, (wurzel: string) => AuflistbarerDateispeicher, (name: string) => string[]][] = [
      ["v1", speicher, () => ["enc"]],
      ["v2", speicher, () => ["enc", "t1"]],
      ["v3", speicher, (name) => name.split("/").slice(0, 3)],
      ["k1", klar, (name) => name.split("/").slice(0, 1)],
    ];
    for (const [unter, mit, weg] of faelle) {
      const wurzel = join(dir, unter);
      const wer = mit(wurzel);
      const { hash, rest } = await dateiUndRest(wer);
      const ordner = join(wurzel, ...weg(wer.name(hash)));
      await rename(ordner, `${ordner}-echt`);
      // Die Verknüpfung führt zu denselben Dateien: Wer ihr folgt, fände sie
      await symlink(`${ordner}-echt`, ordner);
      expect(await readFile(wer.pfad(hash))).toBeTruthy();
      expect(await wer.nachsehen(wer.name(hash)), ordner).toBeUndefined();
      expect(await wer.nachsehen(rest), ordner).toBeUndefined();
    }
  });

  it("die Wurzel selbst darf eine Verknüpfung sein", async () => {
    const echt = join(dir, "echt");
    await mkdir(echt);
    await symlink(echt, join(dir, "wurzel"));
    for (const wer of [klar(join(dir, "wurzel")), speicher(join(dir, "wurzel"))]) {
      const hash = await wer.speichern(text("Rechnung"));
      expect(await wer.nachsehen(wer.name(hash))).toEqual(expect.objectContaining({ groesse: expect.any(Number) }));
    }
  });

  it("Angriff: Namen außerhalb des eigenen Schemas lehnt nachsehen ab und liest nichts", async () => {
    const hash = await speicher().speichern(text("Rechnung"));
    const name = speicher().name(hash);
    const hmac = name.slice(-64);
    const fach = hmac.slice(0, 2);
    const klarHash = await klar().speichern(text("klar"));
    const zweiter = dateispeicher({ verzeichnis: () => dir, verschluesselung: testVerschluesselung(undefined, "t2") });
    const fremd = await zweiter.speichern(text("anderer Schlüssel"));
    await writeFile(join(dir, "geheim"), "außerhalb");

    const fuerVerschluesselt = [
      klar().name(klarHash),
      klarHash,
      `${klarHash}.0123456789ab.tmp`,
      zweiter.name(fremd),
      `enc/t1/../t2/${zweiter.name(fremd).slice("enc/t2/".length)}`,
      `enc/t1/${hmac}`,
      `enc/t1/fach/${hmac}`,
      `enc/t1/${fach}/../${fach}/${hmac}`,
      `enc/t1/${fach}//${hmac}`,
      `enc/t1/${fach}/authorized_keys`,
      `${name}/`,
      `/${name}`,
      `${name}\n`,
      `${name}.0123456789ab.tmp\n`,
      "../geheim",
      join(dir, "geheim"),
      "enc/t1",
      "",
    ];
    for (const falsch of fuerVerschluesselt) await expect(speicher().nachsehen(falsch), falsch).rejects.toThrow("Ungültiger Name");
    for (const falsch of [name, `${name}.0123456789ab.tmp`, klarHash, `${klarHash.slice(0, 2)}/../${klar().name(klarHash)}`, "../geheim", ""]) {
      await expect(klar().nachsehen(falsch), falsch).rejects.toThrow("Ungültiger Name");
    }
  });
});
