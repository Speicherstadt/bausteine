import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { vorlageSql } from "./vorlage.ts";

/*
 * Angriffe auf Siegel über ein Dokument (siegel.ts, pruefung.ts): an den Triggern vorbei geänderte Formate, Siegel und
 * Dokumentfunktionen, gelöschte Trigger, Namen, die Postgres kürzt. Gegen eine eigene Datenbank; ohne TEST_DATABASE_URL
 * übersprungen. Jeder Test hat seine eigene Tabelle.
 */
describe.skipIf(!testUrl)("Angriffe auf Siegel über ein Dokument", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  const befundeZu = (art: string) => db.befundeZu(art);
  const dokument = (id: string) => db.dokument(id);
  const festgeschrieben = (tabelle: string, werte: string) => db.festgeschrieben(tabelle, werte);

  beforeAll(async () => {
    db = await testDatenbank("kern");
    sql = db.sql;
    await db.migrieren(vorlageSql({ praefix: "kern" }));
  });

  afterAll(() => db?.schliessen());

  it("Angriff: meldet eine an den Triggern vorbei ausgetauschte Dokumentfunktion, auch wenn sie den Abgleich blind macht", async () => {
    await sql.unsafe(`
      CREATE TABLE gutschriften (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('gutschriften', 'locked_at');
      -- liefert, was im Dokument steht, statt was in der Tabelle steht; mit Schema, die Vorlage ruft sie mit festem Suchpfad auf
      CREATE FUNCTION kern_doc_blind(rid uuid) RETURNS jsonb LANGUAGE sql STABLE AS
        'SELECT d.body::jsonb FROM public.seals s JOIN public.seal_documents d ON d.seal_id = s.id WHERE s.row_id = rid';
    `);
    const id = await festgeschrieben("gutschriften", "9900");
    await db.vorbei(async (tx) => {
      await tx`update seal_formats set builder = 'kern_doc_blind' where table_name = 'gutschriften'`;
      await tx`update gutschriften set betrag_cent = 1 where id = ${id}`;
    });
    expect((await befundeZu("gutschriften")).map((b) => b.befund)).toEqual([
      "Format weicht vom Eintrag im Audit-Log ab",
      "Dokumentfunktion kern_doc_blind ist nicht mit BEGIN ATOMIC angelegt",
      ...["id", "betrag_cent", "locked_at"].map((spalte) => `Spalte ${spalte} steht nicht im Dokument`),
    ]);

    await db.vorbei((tx) => tx`update seal_formats set builder = 'kern_doc_fehlt' where table_name = 'gutschriften'`);
    expect((await befundeZu("gutschriften")).map((b) => b.befund)).toEqual([
      "Format weicht vom Eintrag im Audit-Log ab",
      "Dokumentfunktion kern_doc_fehlt fehlt",
    ]);
  });

  it("Angriff: meldet ein an den Triggern vorbei angemeldetes Format, mit dem neue Siegel einen Wert nicht mehr abdecken", async () => {
    await sql.unsafe(`
      CREATE TABLE abschluesse (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), summe_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('abschluesse', 'locked_at');
      -- lässt die Summe aus
      CREATE FUNCTION kern_doc_ohne_summe(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC SELECT jsonb_build_object('id', t.id, 'locked_at', t.locked_at) FROM abschluesse t WHERE t.id = $1; END;
    `);
    await db.vorbei((tx) => tx`insert into seal_formats (table_name, format, builder) values ('abschluesse', 2, 'kern_doc_ohne_summe')`);
    const id = await festgeschrieben("abschluesse", "123400");
    expect(await dokument(id)).toMatchObject({ format: 2 });
    await db.vorbei((tx) => tx`update abschluesse set summe_cent = 1 where id = ${id}`);
    expect((await befundeZu("abschluesse")).map((b) => b.befund)).toEqual(["Format fehlt im Audit-Log", "Spalte summe_cent steht nicht im Dokument"]);
  });

  it("Angriff: meldet ein Siegel, das an den Triggern vorbei auf ein Format umgestellt wurde, das einen Wert nicht abdeckt", async () => {
    // Zwei Formate, die für eine Zeile ohne Notiz dasselbe Dokument liefern; erst das zweite deckt die Notiz ab
    const funktion = (name: string, felder: string) => `
      CREATE FUNCTION ${name}(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC SELECT jsonb_strip_nulls(jsonb_build_object('id', t.id, 'wert_cent', t.wert_cent, 'locked_at', t.locked_at${felder})) FROM vertraege t WHERE t.id = $1; END;`;
    await sql.unsafe(`
      CREATE TABLE vertraege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), wert_cent bigint NOT NULL, notiz text, locked_at timestamptz);
      ${funktion("kern_doc_vertrag_1", "")}
      ${funktion("kern_doc_vertrag_2", ", 'notiz', t.notiz")}
      SELECT kern_seal_table('vertraege', 'locked_at', 'kern_doc_vertrag_1');
      SELECT kern_seal_format('vertraege', 'kern_doc_vertrag_2');
    `);
    const id = await festgeschrieben("vertraege", "5000, NULL");
    expect(await dokument(id)).toMatchObject({ format: 2 });
    await db.vorbei(async (tx) => {
      await tx`update seals set format = 1 where row_id = ${id}`;
      await tx`update vertraege set notiz = 'nachträglich' where id = ${id}`;
    });
    // Unter Format 1 ist die Notiz ein Feld, das erst Format 2 liest (spaetere.ts); das meldet die Prüfung auch
    expect(await befundeZu("vertraege")).toEqual([
      { art: "siegel", tabelle: "vertraege", zeile: id, befund: "Spalte vertraege.notiz geändert, die das Siegel nicht abdeckt" },
      { art: "siegel", tabelle: "vertraege", zeile: id, befund: "Siegel weicht vom Eintrag im Audit-Log ab" },
    ]);
  });

  it("Angriff: meldet eine Art, deren Siegel-Trigger gelöscht wurden; ihre Siegel und Zeilen prüft dann niemand", async () => {
    await sql.unsafe(`
      CREATE TABLE zahlungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('zahlungen', 'locked_at');
    `);
    const id = await festgeschrieben("zahlungen", "8800");
    await sql.unsafe("DROP TRIGGER zahlungen_seal ON zahlungen; DROP TRIGGER zahlungen_seal_insert ON zahlungen");
    await db.vorbei((tx) => tx`update zahlungen set betrag_cent = 1 where id = ${id}`);
    expect(await befundeZu("zahlungen")).toEqual([{ art: "siegel", tabelle: "zahlungen", zeile: null, befund: "Siegel-Trigger der Art fehlt" }]);
  });

  // seal_formats ist nur anhängbar, und das Format mit der höchsten Nummer gilt: Eine frei gewählte Nummer bliebe für immer
  // das neueste Format, und nach der höchsten Zahl ließe sich keines mehr anmelden
  it("Angriff: ein direkt in seal_formats eingefügtes Format mit der höchsten Nummer sperrt die Art nicht für jedes weitere Format", async () => {
    await sql.unsafe(`
      CREATE TABLE gebuehren (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('gebuehren', 'locked_at');
    `);
    for (const nummer of [2147483647, 3, 1, 0]) {
      await expect(
        sql`insert into seal_formats (table_name, format, builder) values ('gebuehren', ${nummer}, 'kern_doc_gebuehren_1')`,
        String(nummer),
      ).rejects.toThrow(/Formate der Art gebuehren zählen fortlaufend, das nächste ist 2/);
    }
    await sql.unsafe("ALTER TABLE gebuehren ADD COLUMN notiz text; SELECT kern_seal_format('gebuehren');");
    const id = await festgeschrieben("gebuehren", "100, NULL, 'mit Notiz'");
    expect(JSON.parse((await dokument(id)).body)).toMatchObject({ notiz: "mit Notiz" });
    expect(await befundeZu("gebuehren")).toEqual([]);
  });

  // Auch das erste Format einer Art hat seine Nummer: 0 für den Bestand aus der Umstellung, sonst 1
  it("nimmt als erstes Format einer Art nur 0 oder 1 an, auch bei einem INSERT an der Anmeldung vorbei", async () => {
    for (const nummer of [2147483647, 2, -1]) {
      await expect(
        sql`insert into seal_formats (table_name, format, builder) values ('erinnerungen', ${nummer}, 'kern_doc_erinnerungen_1')`,
        String(nummer),
      ).rejects.toThrow(/Formate der Art erinnerungen zählen fortlaufend, das nächste ist 1/);
    }
    await sql.unsafe(`
      CREATE TABLE erinnerungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stufe integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('erinnerungen', 'locked_at');
    `);
    const id = await festgeschrieben("erinnerungen", "2");
    expect(await dokument(id)).toMatchObject({ format: 1 });
    expect(await befundeZu("erinnerungen")).toEqual([]);
  });

  // Ein neues Format braucht keine Sperre zu umgehen, seal_formats lässt sich ergänzen. Die eingebaute uuid_hash(uuid)
  // liefert eine Zahl aus der id: Als Dokumentfunktion versiegelte sie nichts aus der Zeile, und der Abgleich vergliche
  // die Zahl mit sich selbst.
  it("Angriff: ein direkt in seal_formats eingefügtes Format mit einer Funktion ohne Präfix macht neue Siegel nicht blind", async () => {
    await sql.unsafe(`
      CREATE TABLE ueberweisungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('ueberweisungen', 'locked_at');
    `);
    const anmelden = () => sql`insert into seal_formats (table_name, format, builder) values ('ueberweisungen', 2, 'uuid_hash')`;
    await anmelden().catch(() => undefined);
    const id = await festgeschrieben("ueberweisungen", "9900");
    expect(JSON.parse((await dokument(id)).body)).toMatchObject({ betrag_cent: 9900 });
    await db.vorbei((tx) => tx`update ueberweisungen set betrag_cent = 1 where id = ${id}`);
    expect(await befundeZu("ueberweisungen")).toEqual([{ art: "abgleich", tabelle: "ueberweisungen", zeile: id, befund: "Tabellen weichen vom Dokument ab" }]);
    await expect(anmelden()).rejects.toThrow(/seal_formats_builder_prefix/);
  });

  it("Angriff: meldet ein Format mit einer Funktion ohne Präfix, das mit Rechten am Schema an der Einschränkung vorbei angemeldet wurde", async () => {
    await sql.unsafe(`
      CREATE TABLE abschlaege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('abschlaege', 'locked_at');
    `);
    const zurueck = new Error("zurückrollen");
    let gefunden: Awaited<ReturnType<typeof befundeZu>> = [];
    await sql
      .begin(async (tx) => {
        // Im Schema der Vorlage: Nur dort ruft sie eine Dokumentfunktion auf, eine aus pg_catalog wie uuid_hash fehlte ihr
        await tx.unsafe(`
          ALTER TABLE seal_formats DROP CONSTRAINT IF EXISTS seal_formats_builder_prefix;
          CREATE FUNCTION uuid_hash(rid uuid) RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT jsonb_build_object(''id'', rid)';
          INSERT INTO seal_formats (table_name, format, builder) VALUES ('abschlaege', 2, 'uuid_hash');
        `);
        gefunden = await tx<typeof gefunden>`select art, tabelle, zeile, befund from kern_integrity_problems(100) where tabelle = 'abschlaege'`;
        throw zurueck;
      })
      .catch((fehler: unknown) => {
        if (fehler !== zurueck) throw fehler;
      });
    // uuid_hash liest auch keine Spalte der Tabelle
    expect(gefunden.map((b) => b.befund)).toEqual([
      "Dokumentfunktion uuid_hash trägt nicht das Präfix kern_",
      "Dokumentfunktion uuid_hash ist nicht mit BEGIN ATOMIC angelegt",
      ...["id", "betrag_cent", "locked_at"].map((spalte) => `Spalte ${spalte} steht nicht im Dokument`),
    ]);
  });

  // Ohne Spalte zum Festschreiben fallen ab 61 Bytes <art>_audit und <art>_append_only auf denselben Namen: Die Sperre
  // ersetzte den Trigger des Audit-Logs, und Änderungen an der Tabelle stünden nicht mehr in der Kette.
  it("Angriff: lehnt eine Art ohne Spalte zum Festschreiben ab 61 Bytes ab, statt ihren Audit-Trigger durch die Sperre zu ersetzen", async () => {
    const lang = `hauptbuch_${"z".repeat(51)}`; // 61 Bytes
    await sql.unsafe(`CREATE TABLE ${lang} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text NOT NULL)`);
    await expect(sql.unsafe(`SELECT kern_seal_table('${lang}')`)).rejects.toThrow(/kürzt die Namen zweier Trigger der Art auf denselben/);
    expect(await sql`select tgname from pg_trigger where tgrelid = ${lang}::regclass and not tgisinternal`).toEqual([]);
    expect(await sql`select 1 from seal_formats where table_name = ${lang}`).toEqual([]);
  });

  // Postgres kürzt Namen auf 63 Bytes: Bei einer Art mit 60 Zeichen heißen <art>_seal und <art>_seal_insert danach gleich.
  // Mit CREATE OR REPLACE ersetzte der zweite Trigger still den ersten, und Festschreiben versiegelte nichts mehr.
  it("Angriff: lehnt eine Art ab, deren Trigger Postgres auf denselben Namen kürzt, statt einen durch den anderen zu ersetzen", async () => {
    const lang = "eingangsrechnungen_mit_einem_sehr_langen_namen_".padEnd(60, "x");
    await sql.unsafe(`
      CREATE TABLE ${lang} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      CREATE FUNCTION kern_doc_lang(rid uuid) RETURNS jsonb LANGUAGE sql STABLE BEGIN ATOMIC SELECT to_jsonb(t) FROM ${lang} t WHERE t.id = $1; END;
    `);
    await expect(sql.unsafe(`SELECT kern_seal_table('${lang}', 'locked_at', 'kern_doc_lang')`)).rejects.toThrow(
      /kürzt die Namen zweier Trigger der Art auf denselben/,
    );
    expect(await sql`select tgname from pg_trigger where tgrelid = ${lang}::regclass and not tgisinternal`).toEqual([]);
  });

  // In einer SQL-Funktion geht ein Spaltenname dem gleichnamigen Parameter vor. Hieße der Parameter im Standard wie eine
  // Spalte, läse die Dokumentfunktion nicht die verlangte Zeile, sondern jede, deren id in dieser Spalte steht.
  it("Angriff: versiegelt auch in einer Tabelle mit einer Spalte rid die festgeschriebene Zeile, nicht eine andere", async () => {
    await sql.unsafe(`
      CREATE TABLE retouren (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rid uuid, betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('retouren', 'locked_at');
    `);
    const [erste] = await db.mitAkteur("anna", (tx) => tx`insert into retouren (betrag_cent) values (100) returning id`);
    await db.mitAkteur("anna", (tx) => tx`update retouren set rid = id where id = ${erste!.id}`);
    const id = await festgeschrieben("retouren", `'${erste!.id}', 7700`);
    expect(JSON.parse((await dokument(id)).body)).toEqual({ id, rid: erste!.id, betrag_cent: 7700, locked_at: "2026-03-02T10:00:00+00:00" });
    await db.vorbei((tx) => tx`update retouren set betrag_cent = 1 where id = ${id}`);
    expect(await befundeZu("retouren")).toEqual([{ art: "abgleich", tabelle: "retouren", zeile: id, befund: "Tabellen weichen vom Dokument ab" }]);
  });
});
