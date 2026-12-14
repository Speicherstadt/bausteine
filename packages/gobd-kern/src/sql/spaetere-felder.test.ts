import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { vorlageSql } from "./vorlage.ts";

/*
 * Was ein späteres Format als erstes liest (seal_formats.new_fields), und die Sperre für Migrationen in beide Richtungen
 * (migration.ts), gegen eine eigene Datenbank; ohne TEST_DATABASE_URL übersprungen. Jeder Test hat seine eigene Tabelle.
 */
describe.skipIf(!testUrl)("Spätere Felder und Sperre für Migrationen", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  const befunde = async (art: string) => (await db.befundeZu(art)).map((b) => `${b.art}: ${b.befund}`);

  beforeAll(async () => {
    db = await testDatenbank("kern");
    sql = db.sql;
    await db.migrieren(vorlageSql({ praefix: "kern" }));
  });

  afterAll(() => db?.schliessen());

  // Ein Siegel aus Format 1 deckt eine Spalte, die erst Format 2 liest, nicht ab; der Abgleich liest es mit Format 1
  it("Angriff: eine neue Spalte an einer Zeile eines älteren Formats füllen", async () => {
    await sql.unsafe(`
      CREATE TABLE gutschriften (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('gutschriften', 'locked_at');
    `);
    const alt = await db.festgeschrieben("gutschriften", "500");
    await db.migrieren(`SELECT kern_migration_begin(); ALTER TABLE gutschriften ADD COLUMN skonto_prozent integer;
      SELECT kern_seal_format('gutschriften'); SELECT kern_migration_check();`);
    const neu = await db.festgeschrieben("gutschriften", "700, NULL, 2");
    expect(await sql`select new_fields from seal_formats where table_name = 'gutschriften' order by format`).toEqual([
      { new_fields: [] },
      { new_fields: [{ tabelle: "gutschriften", feld: "skonto_prozent", standard: null }] },
    ]);
    expect(await befunde("gutschriften")).toEqual([]);

    await db.vorbei((tx) => tx`update gutschriften set skonto_prozent = 3 where id = ${alt}`);
    expect(await db.befundeZu("gutschriften")).toEqual([
      { art: "siegel", tabelle: "gutschriften", zeile: alt, befund: "Spalte gutschriften.skonto_prozent geändert, die das Siegel nicht abdeckt" },
    ]);
    // Die Zeile aus Format 2 deckt ihr eigenes Siegel ab: Das ist der Abgleich
    await db.vorbei((tx) => tx`update gutschriften set skonto_prozent = 9 where id = ${neu}`);
    expect(await befunde("gutschriften")).toEqual([
      "siegel: Spalte gutschriften.skonto_prozent geändert, die das Siegel nicht abdeckt",
      "abgleich: Tabellen weichen vom Dokument ab",
    ]);
  });

  // Mit Standardwert trägt Postgres ihn an allen Zeilen ein, auch an festgeschriebenen; das bleibt erlaubt, und ein
  // später geänderter Standardwert ändert daran nichts
  it("hält den Standardwert einer neuen Spalte fest, den Zeilen älterer Formate haben dürfen", async () => {
    await sql.unsafe(`
      CREATE TABLE gebuehren (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('gebuehren', 'locked_at');
    `);
    const alt = await db.festgeschrieben("gebuehren", "100");
    await db.migrieren(`SELECT kern_migration_begin(); ALTER TABLE gebuehren ADD COLUMN waehrung text NOT NULL DEFAULT 'EUR';
      SELECT kern_seal_format('gebuehren'); SELECT kern_migration_check();`);
    expect(await sql`select new_fields from seal_formats where table_name = 'gebuehren' and format = 2`).toEqual([
      { new_fields: [{ tabelle: "gebuehren", feld: "waehrung", standard: "EUR" }] },
    ]);
    expect(await befunde("gebuehren")).toEqual([]);

    await db.migrieren("ALTER TABLE gebuehren ALTER COLUMN waehrung SET DEFAULT 'CHF'");
    expect(await befunde("gebuehren")).toEqual([]);
    await db.vorbei((tx) => tx`update gebuehren set waehrung = 'CHF' where id = ${alt}`);
    expect(await befunde("gebuehren")).toEqual(["siegel: Spalte gebuehren.waehrung geändert, die das Siegel nicht abdeckt"]);
  });

  // Eine eigene Dokumentfunktion nimmt in Format 2 eine Kindtabelle auf; an alten Zeilen gibt es dort nichts
  it("Angriff: Kindzeilen zu einer Zeile eines älteren Formats nachtragen", async () => {
    await sql.unsafe(`
      CREATE TABLE auftraege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kunde text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('auftraege', 'locked_at');
      CREATE TABLE auftrag_notizen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), auftrag_id uuid NOT NULL REFERENCES auftraege, text text NOT NULL);
    `);
    const alt = await db.festgeschrieben("auftraege", "'Kunde A'");
    await db.migrieren(`SELECT kern_migration_begin();
      CREATE FUNCTION kern_doc_auftrag_2(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'kunde', t.kunde, 'locked_at', t.locked_at, 'auftrag_notizen',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'text', n.text) ORDER BY n.id), '[]'::jsonb)
             FROM auftrag_notizen n WHERE n.auftrag_id = t.id))
          FROM auftraege t WHERE t.id = $1; END;
      SELECT kern_seal_format('auftraege', 'kern_doc_auftrag_2', '{}');
      SELECT kern_migration_check();`);
    expect(await sql`select new_fields from seal_formats where table_name = 'auftraege' and format = 2`).toEqual([
      { new_fields: [{ tabelle: "auftrag_notizen", leer: true }] },
    ]);
    expect(await befunde("auftraege")).toEqual([]);

    await db.vorbei((tx) => tx`insert into auftrag_notizen (auftrag_id, text) values (${alt}, 'nachgetragen')`);
    expect(await befunde("auftraege")).toEqual(["siegel: Zeile in auftrag_notizen eingefügt, die das Siegel nicht abdeckt"]);
  });

  // Eine erzeugte Spalte folgt den Spalten, aus denen sie entsteht; Postgres rechnet sie an alten Zeilen aus
  it("nimmt eine erzeugte Spalte nicht unter die später gelesenen Felder", async () => {
    await sql.unsafe(`
      CREATE TABLE zahlungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('zahlungen', 'locked_at');
    `);
    await db.festgeschrieben("zahlungen", "1250");
    await db.migrieren(`SELECT kern_migration_begin();
      ALTER TABLE zahlungen ADD COLUMN betrag_euro numeric GENERATED ALWAYS AS (betrag_cent / 100.0) STORED;
      SELECT kern_seal_format('zahlungen'); SELECT kern_migration_check();`);
    expect(await sql`select new_fields from seal_formats where table_name = 'zahlungen' and format = 2`).toEqual([{ new_fields: [] }]);
    expect(await befunde("zahlungen")).toEqual([]);
  });

  // README, „Neue Kindtabelle“: als Liste oder Objekt. Eine Zeile je Beleg steht als Objekt, an alten Zeilen leer ('{}')
  it("nimmt eine neue Kindtabelle als Objekt auf und meldet erst eine nachgetragene Zeile", async () => {
    await sql.unsafe(`
      CREATE TABLE lieferscheine (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kunde text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('lieferscheine', 'locked_at');
      CREATE TABLE lieferadressen (lieferschein_id uuid PRIMARY KEY REFERENCES lieferscheine, ort text NOT NULL);
    `);
    const alt = await db.festgeschrieben("lieferscheine", "'Kunde A'");
    await db.migrieren(`SELECT kern_migration_begin();
      CREATE FUNCTION kern_doc_lieferschein_2(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'kunde', t.kunde, 'locked_at', t.locked_at, 'lieferadressen',
          coalesce((SELECT jsonb_build_object('ort', a.ort) FROM lieferadressen a WHERE a.lieferschein_id = t.id), '{}'::jsonb))
          FROM lieferscheine t WHERE t.id = $1; END;
      SELECT kern_seal_format('lieferscheine', 'kern_doc_lieferschein_2', '{}');
      SELECT kern_migration_check();`);
    expect(await befunde("lieferscheine")).toEqual([]);

    await db.vorbei((tx) => tx`insert into lieferadressen (lieferschein_id, ort) values (${alt}, 'Hamburg')`);
    expect(await befunde("lieferscheine")).toEqual(["siegel: Zeile in lieferadressen eingefügt, die das Siegel nicht abdeckt"]);
  });

  // Lässt die Dokumentfunktion NULL weg (jsonb_strip_nulls), fehlt das Feld an Kindzeilen, an denen es leer ist; das gilt
  // als leer und darf den Wert an einer anderen Kindzeile derselben Zeile nicht verdecken
  it("Angriff: eine neue Spalte einer Kindtabelle an einer Kindzeile füllen, während sie an einer anderen fehlt", async () => {
    await sql.unsafe(`
      CREATE TABLE rechnungen_nf (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kunde text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('rechnungen_nf', 'locked_at');
      CREATE TABLE posten_nf (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rechnung_id uuid NOT NULL REFERENCES rechnungen_nf, text text NOT NULL);
      CREATE FUNCTION kern_doc_rechnung_nf_2(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'kunde', t.kunde, 'locked_at', t.locked_at, 'posten_nf',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'text', n.text) ORDER BY n.id), '[]'::jsonb)
             FROM posten_nf n WHERE n.rechnung_id = t.id))
          FROM rechnungen_nf t WHERE t.id = $1; END;
      SELECT kern_seal_format('rechnungen_nf', 'kern_doc_rechnung_nf_2', '{}');
    `);
    const [rechnung] = await sql<{ id: string }[]>`insert into rechnungen_nf (kunde) values ('Kunde A') returning id`;
    const alt = rechnung!.id;
    await sql`insert into posten_nf (rechnung_id, text) values (${alt}, 'eins'), (${alt}, 'zwei')`;
    await db.mitAkteur("anna", (tx) => tx`update rechnungen_nf set locked_at = now() where id = ${alt}`);
    await db.festgeschrieben("rechnungen_nf", "'Kunde B'");
    await db.migrieren(`SELECT kern_migration_begin(); ALTER TABLE posten_nf ADD COLUMN rabatt integer;
      CREATE FUNCTION kern_doc_rechnung_nf_3(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'kunde', t.kunde, 'locked_at', t.locked_at, 'posten_nf',
          (SELECT coalesce(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id', n.id, 'text', n.text, 'rabatt', n.rabatt)) ORDER BY n.id), '[]'::jsonb)
             FROM posten_nf n WHERE n.rechnung_id = t.id))
          FROM rechnungen_nf t WHERE t.id = $1; END;
      SELECT kern_seal_format('rechnungen_nf', 'kern_doc_rechnung_nf_3', '{}');
      SELECT kern_migration_check();`);
    expect(await sql`select new_fields from seal_formats where table_name = 'rechnungen_nf' and format = 3`).toEqual([
      { new_fields: [{ tabelle: "posten_nf", feld: "rabatt", teil: "posten_nf", standard: null }] },
    ]);
    expect(await befunde("rechnungen_nf")).toEqual([]);

    await db.vorbei((tx) => tx`update posten_nf set rabatt = 50 where id = (select id from posten_nf where rechnung_id = ${alt} order by id limit 1)`);
    expect(await befunde("rechnungen_nf")).toEqual(["siegel: Spalte posten_nf.rabatt geändert, die das Siegel nicht abdeckt"]);
  });

  // Die Zuordnung prüft der Kern an einer Zeile, die es gibt: Ein Feld unter einem anderen Schlüssel fände er später nicht
  it("lehnt ein Format ab, dessen Dokument eine neue Spalte nicht unter ihrem Namen führt", async () => {
    await sql.unsafe(`
      CREATE TABLE quittungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('quittungen', 'locked_at');
      ALTER TABLE quittungen ADD COLUMN zweck text;
      CREATE FUNCTION kern_doc_quittung_2(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'betrag_cent', t.betrag_cent, 'locked_at', t.locked_at, 'verwendung', t.zweck)
          FROM quittungen t WHERE t.id = $1; END;
    `);
    await db.festgeschrieben("quittungen", "100");
    await expect(sql`select kern_seal_format('quittungen', 'kern_doc_quittung_2', '{}')`).rejects.toThrow(
      /Das Dokument von kern_doc_quittung_2 führt quittungen\.zweck nicht unter seinem Namen/,
    );
  });

  // new_fields gilt nur so, wie es in der Kette steht
  it("Angriff: new_fields eines Formats an den Triggern vorbei leeren", async () => {
    await sql.unsafe(`
      CREATE TABLE belege_nf (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('belege_nf', 'locked_at');
      ALTER TABLE belege_nf ADD COLUMN konto text;
      SELECT kern_seal_format('belege_nf');
    `);
    await db.vorbei((tx) => tx`update seal_formats set new_fields = '[]' where table_name = 'belege_nf' and format = 2`);
    expect(await befunde("belege_nf")).toEqual(["siegel: Format weicht vom Eintrag im Audit-Log ab"]);
  });

  // Angriff: Eine Migration ersetzt den Abgleich so, dass er nichts mehr findet; der Befund von vorher verschwindet
  it("hält eine Migration auf, die einen Befund verschwinden lässt, außer sie sagt es mit befunde_beseitigen", async () => {
    await sql.unsafe(`
      CREATE TABLE kassenbuch (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('kassenbuch', 'locked_at');
    `);
    const id = await db.festgeschrieben("kassenbuch", "100");
    await db.vorbei((tx) => tx`update kassenbuch set betrag_cent = 1 where id = ${id}`);
    expect(await befunde("kassenbuch")).toEqual(["abgleich: Tabellen weichen vom Dokument ab"]);

    const verdecken = `SELECT kern_migration_begin();
      SET LOCAL session_replication_role = replica; UPDATE kassenbuch SET betrag_cent = 100 WHERE id = '${id}';
      SET LOCAL session_replication_role = origin;`;
    await expect(db.migrieren(`${verdecken} SELECT kern_migration_check();`)).rejects.toThrow(
      /Die Migration lässt 1 Befunde verschwinden, zuerst: abgleich kassenbuch/,
    );
    expect(await befunde("kassenbuch")).toEqual(["abgleich: Tabellen weichen vom Dokument ab"]);

    await db.migrieren(`${verdecken} SELECT kern_migration_check(befunde_beseitigen => true);`);
    expect(await befunde("kassenbuch")).toEqual([]);
  });
});
