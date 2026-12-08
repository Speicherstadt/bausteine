import { createHash } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { vorlageSql } from "./vorlage.ts";

/*
 * Siegel über ein Dokument mit Formatversion (siegel.ts), Abgleich der Tabellen (pruefung.ts) und die Sperre für
 * Migrationen (migration.ts), gegen eine eigene Datenbank; ohne TEST_DATABASE_URL übersprungen. Jeder Test hat seine
 * eigene Tabelle, damit Befunde und Umbauten eines Tests die anderen nicht berühren.
 */
describe.skipIf(!testUrl)("Siegel über ein Dokument", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
  const befundeZu = (art: string) => db.befundeZu(art);
  const dokument = (id: string) => db.dokument(id);
  const festgeschrieben = (tabelle: string, werte: string) => db.festgeschrieben(tabelle, werte);

  beforeAll(async () => {
    db = await testDatenbank("kern");
    sql = db.sql;
    await db.migrieren(vorlageSql({ praefix: "kern" }));
  });

  afterAll(() => db?.schliessen());

  it("versiegelt beim Festschreiben ein Dokument mit Formatversion; der Hash geht über seinen Text", async () => {
    await sql.unsafe(`
      CREATE TABLE belege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent integer NOT NULL, datum date NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('belege', 'locked_at');
    `);
    const id = await festgeschrieben("belege", "11900, '2026-03-01'");
    const d = await dokument(id);
    expect(d.table_name).toBe("belege");
    expect(d.format).toBe(1);
    expect(JSON.parse(d.body)).toEqual({ id, betrag_cent: 11900, datum: "2026-03-01", locked_at: "2026-03-02T10:00:00+00:00" });
    expect(d.digest).toBe(sha256(d.body));
    expect(await sql`select table_name, format, builder from seal_formats where table_name = 'belege'`).toEqual([
      { table_name: "belege", format: 1, builder: "kern_doc_belege_1" },
    ]);
    expect(await befundeZu("belege")).toEqual([]);
  });

  it("ist verlustfrei: Die Zeilen einer Art samt Kindzeilen lassen sich aus dem Dokument aufbauen", async () => {
    await sql.unsafe(`
      CREATE TABLE rechnungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), nummer text NOT NULL, locked_at timestamptz);
      CREATE TABLE positionen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rechnung_id uuid NOT NULL REFERENCES rechnungen,
        nr integer NOT NULL, text text NOT NULL, betrag_cent bigint NOT NULL, satz numeric(5,2));
      CREATE FUNCTION kern_doc_rechnung(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC
        SELECT jsonb_build_object('id', r.id, 'nummer', r.nummer, 'locked_at', r.locked_at, 'positionen', coalesce((
                 SELECT jsonb_agg(jsonb_build_object('id', p.id, 'rechnung_id', p.rechnung_id, 'nr', p.nr, 'text', p.text,
                          'betrag_cent', p.betrag_cent, 'satz', p.satz) ORDER BY p.nr)
                   FROM positionen p WHERE p.rechnung_id = r.id), '[]'::jsonb))
          FROM rechnungen r WHERE r.id = rid;
      END;
      SELECT kern_seal_table('rechnungen', 'locked_at', 'kern_doc_rechnung');
    `);
    const [r] = await db.mitAkteur("anna", (tx) => tx`insert into rechnungen (nummer) values ('RE-1') returning id`);
    await db.mitAkteur("anna", async (tx) => {
      await tx`insert into positionen (rechnung_id, nr, text, betrag_cent, satz) values (${r!.id}, 1, 'Beratung „A“', 10000, 19.00), (${r!.id}, 2, 'Fahrt', 4250, null)`;
      await tx`update rechnungen set locked_at = '2026-03-02 10:00:00+00' where id = ${r!.id}`;
    });
    const d = await dokument(r!.id);
    expect(JSON.parse(d.body).positionen.map((p: { text: string }) => p.text)).toEqual(["Beratung „A“", "Fahrt"]);
    const [aufgebaut] = await sql`
      select jsonb_populate_record(null::rechnungen, d.body::jsonb) = (select k from rechnungen k where k.id = s.row_id) as kopf,
             (select array_agg(x order by x.nr) from jsonb_populate_recordset(null::positionen, d.body::jsonb -> 'positionen') x)
               = (select array_agg(p order by p.nr) from positionen p where p.rechnung_id = s.row_id) as kindzeilen
        from seals s join seal_documents d on d.seal_id = s.id where s.row_id = ${r!.id}`;
    expect(aufgebaut).toEqual({ kopf: true, kindzeilen: true });
    expect(await befundeZu("rechnungen")).toEqual([]);

    // Auch eine geänderte Kindzeile ist ein Befund des Abgleichs
    await db.vorbei((tx) => tx`update positionen set betrag_cent = 1 where rechnung_id = ${r!.id} and nr = 2`);
    expect(await befundeZu("rechnungen")).toEqual([{ art: "abgleich", tabelle: "rechnungen", zeile: r!.id, befund: "Tabellen weichen vom Dokument ab" }]);
  });

  it("lässt Tabelle und Spalten umbenennen: kein Befund, die Sperre hält, die Art und ihre Feldnamen bleiben", async () => {
    await sql.unsafe(`
      CREATE TABLE quittungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), summe_cent integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('quittungen', 'locked_at');
    `);
    const alt = await festgeschrieben("quittungen", "500");
    await db.migrieren(`
      SELECT kern_migration_begin();
      ALTER TABLE quittungen RENAME COLUMN summe_cent TO betrag_cent;
      ALTER TABLE quittungen RENAME COLUMN locked_at TO fest_am;
      ALTER TABLE quittungen RENAME TO kassenbelege;
      SELECT kern_migration_check();
    `);
    expect(await befundeZu("quittungen")).toEqual([]);
    // Angriff: Nach dem Umbenennen der Spalte zum Festschreiben darf die Sperre nicht still offen sein
    await expect(sql`update kassenbelege set betrag_cent = 1 where id = ${alt}`).rejects.toThrow(/ist festgeschrieben/);
    await expect(sql`delete from kassenbelege where id = ${alt}`).rejects.toThrow(/ist festgeschrieben/);

    const [entwurf] = await db.mitAkteur("anna", (tx) => tx`insert into kassenbelege (betrag_cent) values (700) returning id`);
    await db.mitAkteur("anna", (tx) => tx`update kassenbelege set betrag_cent = 750 where id = ${entwurf!.id}`);
    await db.mitAkteur("anna", (tx) => tx`update kassenbelege set fest_am = '2026-04-01 08:00:00+00' where id = ${entwurf!.id}`);
    const d = await dokument(entwurf!.id);
    expect(d.table_name).toBe("quittungen");
    expect(JSON.parse(d.body)).toEqual({ id: entwurf!.id, summe_cent: 750, locked_at: "2026-04-01T08:00:00+00:00" });
    expect(await befundeZu("quittungen")).toEqual([]);
  });

  it("lässt einen Typ wechseln: Postgres verlangt die angepasste Dokumentfunktion, eine falsche hält die Sperre für Migrationen auf", async () => {
    await sql.unsafe(`
      CREATE TABLE spesen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent integer NOT NULL, tag date NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('spesen', 'locked_at');
    `);
    const id = await festgeschrieben("spesen", "2550, '2026-02-03'");
    await expect(sql`alter table spesen alter column betrag_cent type bigint`).rejects.toThrow(/cannot alter type of a column used by a function/);
    await expect(sql`alter table spesen drop column tag`).rejects.toThrow(/because other objects depend on it/);

    const umbau = (tag: string) => `
      SELECT kern_migration_begin();
      DROP FUNCTION kern_doc_spesen_1(uuid);
      ALTER TABLE spesen ALTER COLUMN betrag_cent TYPE bigint;
      ALTER TABLE spesen ALTER COLUMN tag TYPE timestamp;
      CREATE FUNCTION kern_doc_spesen_1(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC
        SELECT jsonb_build_object('id', t.id, 'betrag_cent', t.betrag_cent, 'tag', ${tag}, 'locked_at', t.locked_at) FROM spesen t WHERE t.id = rid;
      END;
      SELECT kern_seal_format('spesen');
      SELECT kern_migration_check();
    `;
    // Ohne Umrechnung stünde im Dokument ein Tag, in der Tabelle ein Zeitpunkt
    await expect(db.migrieren(umbau("t.tag"))).rejects.toThrow(
      /Die Migration erzeugt 1 neue Befunde, zuerst: abgleich spesen .*: Tabellen weichen vom Dokument ab/,
    );
    expect(await sql`select data_type from information_schema.columns where table_name = 'spesen' and column_name = 'betrag_cent'`).toEqual([
      { data_type: "integer" },
    ]);

    await db.migrieren(umbau("t.tag::date"));
    expect(
      await sql`select data_type from information_schema.columns where table_name = 'spesen' and column_name in ('betrag_cent', 'tag') order by 1`,
    ).toEqual([{ data_type: "bigint" }, { data_type: "timestamp without time zone" }]);
    expect((await dokument(id)).digest).toBe(sha256((await dokument(id)).body));
    // Das alte Format rechnet auf den Tag zurück; neue Siegel decken mit dem neuen Format den ganzen Zeitpunkt ab
    const neu = await festgeschrieben("spesen", "100, '2026-02-04 14:30:00'");
    expect(await dokument(neu)).toMatchObject({ format: 2 });
    expect(JSON.parse((await dokument(neu)).body).tag).toBe("2026-02-04T14:30:00");
    expect(await befundeZu("spesen")).toEqual([]);
  });

  it("meldet einen geänderten Wert im Abgleich und ein geändertes Dokument in der Siegelprüfung", async () => {
    await sql.unsafe(`
      CREATE TABLE buchungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('buchungen', 'locked_at');
    `);
    const [wert, text, kaputt, ohneDokument, geloescht, offen] = await Promise.all([1, 2, 3, 4, 5, 6].map((n) => festgeschrieben("buchungen", `${n}000`)));
    const [ohneSiegel] = await sql`select gen_random_uuid() as id`;
    await db.vorbei(async (tx) => {
      await tx`update buchungen set betrag_cent = 1 where id = ${wert!}`;
      await tx`update seal_documents d set body = replace(body, '2000', '2') from seals s where s.id = d.seal_id and s.row_id = ${text!}`;
      await tx`update seal_documents d set body = 'kein JSON' from seals s where s.id = d.seal_id and s.row_id = ${kaputt!}`;
      await tx`delete from seal_documents d using seals s where s.id = d.seal_id and s.row_id = ${ohneDokument!}`;
      await tx`delete from buchungen where id = ${geloescht!}`;
      await tx`update buchungen set locked_at = null where id = ${offen!}`;
      await tx`insert into buchungen (id, betrag_cent, locked_at) values (${ohneSiegel!.id}, 7000, now())`;
    });
    const gefunden = await befundeZu("buchungen");
    const zu = (id: string) => gefunden.filter((b) => b.zeile === id).map((b) => `${b.art}: ${b.befund}`);
    expect(zu(wert!)).toEqual(["abgleich: Tabellen weichen vom Dokument ab"]);
    expect(zu(text!)).toEqual(["siegel: Inhalt passt nicht zum Siegel", "abgleich: Tabellen weichen vom Dokument ab"]);
    expect(zu(kaputt!)).toEqual(["siegel: Inhalt passt nicht zum Siegel", "abgleich: Tabellen weichen vom Dokument ab"]);
    expect(zu(ohneDokument!)).toEqual(["siegel: Dokument zum Siegel fehlt"]);
    expect(zu(geloescht!)).toEqual(["siegel: Versiegelter Datensatz fehlt"]);
    expect(zu(offen!)).toEqual(["siegel: Festschreibung aufgehoben"]);
    expect(zu(ohneSiegel!.id)).toEqual(["siegel: Festgeschrieben, aber ohne Siegel"]);
    expect(gefunden).toHaveLength(9);
  });

  it("nimmt eine neue Spalte erst mit einem neuen Format ins Dokument und meldet sie bis dahin", async () => {
    await sql.unsafe(`
      CREATE TABLE mahnungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stufe integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('mahnungen', 'locked_at');
    `);
    const alt = await festgeschrieben("mahnungen", "1");
    const neueSpalte = "SELECT kern_migration_begin(); ALTER TABLE mahnungen ADD COLUMN gebuehr_cent bigint;";
    await expect(db.migrieren(`${neueSpalte} SELECT kern_migration_check();`)).rejects.toThrow(
      /zuerst: siegel mahnungen : Spalte gebuehr_cent steht nicht im Dokument/,
    );

    await db.migrieren(`${neueSpalte} SELECT kern_seal_format('mahnungen'); SELECT kern_migration_check();`);
    const neu = await festgeschrieben("mahnungen", "2, NULL, 500");
    expect(await dokument(alt)).toMatchObject({ format: 1 });
    expect(JSON.parse((await dokument(alt)).body)).not.toHaveProperty("gebuehr_cent");
    expect(await dokument(neu)).toMatchObject({ format: 2 });
    expect(JSON.parse((await dokument(neu)).body)).toEqual({ id: neu, stufe: 2, gebuehr_cent: 500, locked_at: "2026-03-02T10:00:00+00:00" });
    expect(await befundeZu("mahnungen")).toEqual([]);

    // Fällt eine Spalte an den Sperren vorbei wieder aus dem neuesten Format, steht das in der Prüfung
    await sql.unsafe("ALTER TABLE mahnungen ADD COLUMN notiz text");
    expect(await befundeZu("mahnungen")).toEqual([{ art: "siegel", tabelle: "mahnungen", zeile: null, befund: "Spalte notiz steht nicht im Dokument" }]);
  });

  it("nimmt als eigene Dokumentfunktion nur eine mit Präfix, uuid und jsonb", async () => {
    await sql.unsafe(`
      CREATE TABLE angebote (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), titel text, locked_at timestamptz);
      CREATE FUNCTION fremd_doc(rid uuid) RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT to_jsonb(t) FROM angebote t WHERE t.id = rid';
      CREATE FUNCTION kern_doc_text(rid uuid) RETURNS text LANGUAGE sql STABLE AS 'SELECT t.titel FROM angebote t WHERE t.id = rid';
      CREATE FUNCTION kern_doc_zahl(nr integer) RETURNS jsonb LANGUAGE sql STABLE AS 'SELECT to_jsonb(nr)';
    `);
    for (const funktion of ["fremd_doc", "kern_doc_text", "kern_doc_zahl", "kern_doc_gibt_es_nicht"]) {
      await expect(sql`select kern_seal_table('angebote', 'locked_at', ${funktion})`).rejects.toThrow(
        /muss mit kern_ beginnen, eine uuid nehmen und jsonb liefern/,
      );
    }
    expect(await sql`select 1 from seal_formats where table_name = 'angebote'`).toEqual([]);
  });

  it("Angriff: meldet eine an den Triggern vorbei ausgetauschte Dokumentfunktion, auch wenn sie den Abgleich blind macht", async () => {
    await sql.unsafe(`
      CREATE TABLE gutschriften (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('gutschriften', 'locked_at');
      -- liefert, was im Dokument steht, statt was in der Tabelle steht
      CREATE FUNCTION kern_doc_blind(rid uuid) RETURNS jsonb LANGUAGE sql STABLE AS
        'SELECT d.body::jsonb FROM seals s JOIN seal_documents d ON d.seal_id = s.id WHERE s.row_id = rid';
    `);
    const id = await festgeschrieben("gutschriften", "9900");
    await db.vorbei(async (tx) => {
      await tx`update seal_formats set builder = 'kern_doc_blind' where table_name = 'gutschriften'`;
      await tx`update gutschriften set betrag_cent = 1 where id = ${id}`;
    });
    expect(await befundeZu("gutschriften")).toEqual([
      { art: "siegel", tabelle: "gutschriften", zeile: null, befund: "Format weicht vom Eintrag im Audit-Log ab" },
    ]);

    await db.vorbei((tx) => tx`update seal_formats set builder = 'kern_doc_fehlt' where table_name = 'gutschriften'`);
    expect((await befundeZu("gutschriften")).map((b) => b.befund)).toEqual([
      "Format weicht vom Eintrag im Audit-Log ab",
      "Dokumentfunktion kern_doc_fehlt fehlt",
    ]);
  });

  // Ein neues Format braucht keine Sperre zu umgehen, seal_formats lässt sich ergänzen. Die eingebaute uuid_hash(uuid)
  // liefert eine Zahl aus der id: Als Dokumentfunktion versiegelte sie nichts aus der Zeile, und der Abgleich vergliche
  // die Zahl mit sich selbst.
  it("Angriff: ein direkt in seal_formats eingefügtes Format mit einer Funktion ohne Präfix macht neue Siegel nicht blind", async () => {
    await sql.unsafe(`
      CREATE TABLE zahlungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('zahlungen', 'locked_at');
    `);
    const anmelden = () => sql`insert into seal_formats (table_name, format, builder) values ('zahlungen', 2, 'uuid_hash')`;
    await anmelden().catch(() => undefined);
    const id = await festgeschrieben("zahlungen", "9900");
    expect(JSON.parse((await dokument(id)).body)).toMatchObject({ betrag_cent: 9900 });
    await db.vorbei((tx) => tx`update zahlungen set betrag_cent = 1 where id = ${id}`);
    expect(await befundeZu("zahlungen")).toEqual([{ art: "abgleich", tabelle: "zahlungen", zeile: id, befund: "Tabellen weichen vom Dokument ab" }]);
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
        await tx.unsafe(`
          ALTER TABLE seal_formats DROP CONSTRAINT IF EXISTS seal_formats_builder_prefix;
          INSERT INTO seal_formats (table_name, format, builder) VALUES ('abschlaege', 2, 'uuid_hash');
        `);
        gefunden = await tx<typeof gefunden>`select art, tabelle, zeile, befund from kern_integrity_problems(100) where tabelle = 'abschlaege'`;
        throw zurueck;
      })
      .catch((fehler: unknown) => {
        if (fehler !== zurueck) throw fehler;
      });
    expect(gefunden).toEqual([{ art: "siegel", tabelle: "abschlaege", zeile: null, befund: "Dokumentfunktion uuid_hash trägt nicht das Präfix kern_" }]);
  });

  it("hält eine Migration nur bei einem neuen Befund auf, nicht bei einem, den es schon gab", async () => {
    await sql.unsafe(`
      CREATE TABLE lieferscheine (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), menge integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('lieferscheine', 'locked_at');
    `);
    const [alt, neu] = [await festgeschrieben("lieferscheine", "3"), await festgeschrieben("lieferscheine", "4")];
    await db.vorbei((tx) => tx`update lieferscheine set menge = 30 where id = ${alt}`);
    const vorher = [{ art: "abgleich", tabelle: "lieferscheine", zeile: alt, befund: "Tabellen weichen vom Dokument ab" }];
    expect(await befundeZu("lieferscheine")).toEqual(vorher);

    await db.migrieren("SELECT kern_migration_begin(); ALTER TABLE lieferscheine RENAME COLUMN menge TO anzahl; SELECT kern_migration_check();");
    expect(await befundeZu("lieferscheine")).toEqual(vorher);

    // Angriff: eine Migration, die einen festgeschriebenen Wert umrechnet
    const umrechnen = `SELECT kern_migration_begin(); SET LOCAL session_replication_role = replica;
      UPDATE lieferscheine SET anzahl = anzahl * 10 WHERE id = '${neu}'; SET LOCAL session_replication_role = origin; SELECT kern_migration_check();`;
    await expect(db.migrieren(umrechnen)).rejects.toThrow(/Die Migration erzeugt 1 neue Befunde, zuerst: abgleich lieferscheine/);
    expect(await sql`select anzahl from lieferscheine where id = ${neu}`).toEqual([{ anzahl: 4 }]);

    await expect(sql`select kern_migration_check()`).rejects.toThrow(/kern_migration_check\(\) ohne kern_migration_begin\(\) in derselben Transaktion/);
  });

  it("baut den Standard auch für breite Tabellen und Tabellen in einem anderen Schema", async () => {
    const spalten = Array.from({ length: 60 }, (_, i) => `s${i} integer DEFAULT ${i}`).join(", ");
    await sql.unsafe(`
      CREATE SCHEMA neu;
      CREATE TABLE neu.breit (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ${spalten});
      SELECT kern_seal_table('neu.breit');
    `);
    const [zeile] = await db.mitAkteur("anna", (tx) => tx`insert into neu.breit default values returning id`);
    const d = await dokument(zeile!.id);
    expect(d.table_name).toBe("breit");
    expect(Object.keys(JSON.parse(d.body))).toHaveLength(61);
    expect(JSON.parse(d.body)).toMatchObject({ id: zeile!.id, s0: 0, s59: 59 });
    expect(await befundeZu("breit")).toEqual([]);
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
