import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dateispeicher, type Speicher, sha256Of } from "./dateispeicher.ts";
import { objektspeicher } from "./objektspeicher/index.ts";
import { testZiel } from "./testing/s3.ts";
import { testVerschluesselung } from "./testing/verschluesselung.ts";

// Verfahrensdoku (KERN_TEXTE.dateienVerschluesselt): Entschlüsselt gleicht jede Datei Byte für Byte der abgelegten,
// belegt durch ihren SHA-256 im Datensatz. Das hält der Vergleich mit dem Hash nach dem Entschlüsseln, nicht die
// Verschlüsselung der App: Hier geht die Datei unter dem Namen auf, enthält aber eine andere. Der Bucket nur mit
// TEST_S3_URL (Garage aus scripts/garage-test.sh).

const text = (wert: string) => new TextEncoder().encode(wert);

/** Eine Namensfunktion, die allen Hashes denselben Namen gibt: Jedes Chiffrat geht unter diesem Namen auf */
function einName() {
  const basis = testVerschluesselung(randomBytes(32), `h${randomBytes(6).toString("hex")}`);
  return { ...basis, name: () => `ab${"c".repeat(62)}` };
}

async function liefertNieEinenAnderenInhalt(speicher: Speicher) {
  const rechnung = text("Rechnung 2026-001 an Erika Mustermann über 119,00 €");
  const hash = await speicher.speichern(rechnung);
  expect(hash).toBe(sha256Of(rechnung));
  await speicher.speichern(text("Quittung 12,50 €")); // ersetzt die Datei unter dem gemeinsamen Namen

  await expect(speicher.laden(hash)).rejects.toThrow(`Belegdatei ${hash} ist beschädigt`);
  expect(await speicher.pruefen(hash)).toBe("beschädigt");
}

describe("verschlüsselt liefert laden nie einen anderen Inhalt als den zum Hash, auch wenn die Datei unter dem Namen aufgeht", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "gobd-kern-hash-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("im Dateisystem", async () => {
    await liefertNieEinenAnderenInhalt(dateispeicher({ verzeichnis: () => dir, bezeichnung: "Belegdatei", verschluesselung: einName() }));
  });

  it.skipIf(!testZiel)("im Bucket", async () => {
    const s3 = testZiel as NonNullable<typeof testZiel>;
    await liefertNieEinenAnderenInhalt(objektspeicher({ ...s3, bezeichnung: "Belegdatei", verschluesselung: einName() }));
  });
});
