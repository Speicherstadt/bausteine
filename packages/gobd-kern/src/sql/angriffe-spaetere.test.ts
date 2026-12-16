import type postgres from "postgres";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { vorlageSql } from "./vorlage.ts";

/*
 * Angriffe auf später gelesene Felder (spaetere.ts), aus der Sicherheitsprüfung von #73; gegen eine eigene Datenbank,
 * ohne TEST_DATABASE_URL übersprungen. Jeder Test hat seine eigene Datenbank: Eine Zeile, an der die Prüfung scheitert,
 * hielte sonst auch die Migrationen der folgenden Tests auf.
 */
describe.skipIf(!testUrl)("Angriffe auf später gelesene Felder", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  beforeEach(async () => {
    db = await testDatenbank("kern");
    sql = db.sql;
    await db.migrieren(vorlageSql({ praefix: "kern" }));
  });

  afterEach(() => db?.schliessen());

  // Die Prüfung je Zeile fängt Fehler ab (integrity_rows), die Prüfung späterer Felder an Zeilen älterer Formate nicht.
  // Die Rolle der App schreibt die neue Kindtabelle (die Kindzeilen sperrt die App selbst) und legt mit einer Zeile, an der
  // die Dokumentfunktion von Format 2 scheitert, die ganze Prüfung lahm: auch die Manipulation an einer anderen Art bleibt
  // ungemeldet, und keine Migration kommt mehr an kern_migration_begin() vorbei.
  it("Angriff: eine Kindzeile, an der die Prüfung späterer Felder scheitert, legt die übrigen Befunde nicht lahm", async () => {
    await sql.unsafe(`
      CREATE TABLE lieferungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kunde text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('lieferungen', 'locked_at');
      CREATE TABLE zaehler (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stand integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('zaehler', 'locked_at');
    `);
    const alt = await db.festgeschrieben("lieferungen", "'Kunde A'");
    await db.migrieren(`SELECT kern_migration_begin();
      CREATE TABLE lieferung_scans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), lieferung_id uuid NOT NULL REFERENCES lieferungen, daten json NOT NULL);
      CREATE FUNCTION kern_doc_lieferung_2(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'kunde', t.kunde, 'locked_at', t.locked_at, 'lieferung_scans',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'daten', n.daten) ORDER BY n.id), '[]'::jsonb)
             FROM lieferung_scans n WHERE n.lieferung_id = t.id))
          FROM lieferungen t WHERE t.id = $1; END;
      SELECT kern_seal_format('lieferungen', 'kern_doc_lieferung_2', '{}');
      SELECT kern_migration_check();`);
    const stand = await db.festgeschrieben("zaehler", "120");
    const app = await db.appRolle(["lieferung_scans"]);
    expect(await db.befunde()).toEqual([]);

    // Manipulation an einer anderen Art, an den Triggern vorbei
    await db.vorbei((tx) => tx`update zaehler set stand = 1 where id = ${stand}`);
    // json nimmt \u0000 an, jsonb nicht: Die Dokumentfunktion von Format 2 scheitert an der alten Lieferung
    await db.alsRolle(app, (tx) => tx.unsafe(`insert into lieferung_scans (lieferung_id, daten) values ('${alt}', '{"a": "\\u0000"}')`));

    const befunde = await db.befunde();
    expect(befunde).toContainEqual({ art: "abgleich", tabelle: "zaehler", zeile: stand, befund: "Tabellen weichen vom Dokument ab" });
    expect(befunde.filter((b) => b.tabelle === "lieferungen" && b.zeile === alt)).not.toEqual([]);
  });

  // Die Gegenprobe in kern_seal_format liest nur die zuletzt versiegelte Zeile. Hat sie keine Kindzeilen, ist jede neue
  // Spalte einer Kindtabelle „unter ihrem Namen“, auch wenn die Dokumentfunktion sie anders nennt. Danach findet die
  // Prüfung die Spalte an Zeilen älterer Formate nie, und ein Wert dort bleibt ungemeldet.
  it("Angriff: neue Spalte einer Kindtabelle an einer alten Zeile füllen, deren Dokument sie unter anderem Namen führt", async () => {
    await sql.unsafe(`
      CREATE TABLE bestellungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kunde text NOT NULL, locked_at timestamptz);
      CREATE TABLE bestell_posten (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bestellung_id uuid NOT NULL REFERENCES bestellungen, betrag_cent bigint NOT NULL);
      CREATE FUNCTION kern_doc_bestellung(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'kunde', t.kunde, 'locked_at', t.locked_at, 'bestell_posten',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'betrag_cent', n.betrag_cent) ORDER BY n.id), '[]'::jsonb)
             FROM bestell_posten n WHERE n.bestellung_id = t.id))
          FROM bestellungen t WHERE t.id = $1; END;
      SELECT kern_seal_table('bestellungen', 'locked_at', 'kern_doc_bestellung', '{}');
    `);
    // Eine alte Bestellung mit Posten, danach eine ohne: Sie ist die zuletzt versiegelte Zeile
    const [zeile] = await db.mitAkteur("anna", (tx) => tx<{ id: string }[]>`insert into bestellungen (kunde) values ('Kunde A') returning id`);
    const alt = zeile!.id;
    await db.mitAkteur("anna", (tx) => tx`insert into bestell_posten (bestellung_id, betrag_cent) values (${alt}, 1000)`);
    await db.mitAkteur("anna", (tx) => tx`update bestellungen set locked_at = '2026-03-02 10:00:00+00' where id = ${alt}`);
    await db.festgeschrieben("bestellungen", "'Kunde B'");

    const format2 = db.migrieren(`SELECT kern_migration_begin();
      ALTER TABLE bestell_posten ADD COLUMN rabatt_cent bigint;
      CREATE FUNCTION kern_doc_bestellung_2(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'kunde', t.kunde, 'locked_at', t.locked_at, 'bestell_posten',
          (SELECT coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'betrag_cent', n.betrag_cent, 'rabatt', n.rabatt_cent) ORDER BY n.id), '[]'::jsonb)
             FROM bestell_posten n WHERE n.bestellung_id = t.id))
          FROM bestellungen t WHERE t.id = $1; END;
      SELECT kern_seal_format('bestellungen', 'kern_doc_bestellung_2', '{}');
      SELECT kern_migration_check();`);
    // Sicher ist beides: Der Kern lehnt das Format ab, oder die Prüfung meldet den Wert an der alten Bestellung
    const angenommen = await format2.then(
      () => true,
      (fehler: Error) => {
        expect(fehler.message).toMatch(/Das Dokument von kern_doc_bestellung_2 führt bestell_posten\.rabatt_cent nicht unter seinem Namen/);
        return false;
      },
    );
    if (!angenommen) return;

    await db.vorbei((tx) => tx`update bestell_posten set rabatt_cent = 900 where bestellung_id = ${alt}`);
    expect(await db.befundeZu("bestellungen")).toEqual([
      { art: "siegel", tabelle: "bestellungen", zeile: alt, befund: "Spalte bestell_posten.rabatt_cent geändert, die das Siegel nicht abdeckt" },
    ]);
  });
});
