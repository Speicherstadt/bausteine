import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import type postgres from "postgres";
import { afterEach, describe, expect, it } from "vitest";
import { type Befund, type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { umstellungSql } from "./umstellung.ts";
import { ANWEISUNGSGRENZE } from "./vorlage.ts";

/*
 * Umstellung eines Bestands aus der Vorlage 0.3 (Siegel über die Zeile) auf Dokumente (umstellung.ts). Die alte Vorlage
 * liegt als Datei bei, wie vorlageSql({ praefix: "kern" }) sie in 0.3.0 lieferte. Jeder Test hat seine eigene Datenbank;
 * ohne TEST_DATABASE_URL übersprungen.
 */
const VORLAGE_0_3 = readFileSync(new URL("../testing/vorlage-0.3.sql", import.meta.url), "utf8");

const TABELLEN = `
  CREATE TYPE zustand AS ENUM ('neu', 'gebucht');
  CREATE TABLE belege (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(), nummer text NOT NULL, betrag_cent bigint NOT NULL, satz numeric(5,2), datum date,
    erfasst_am timestamptz, uhrzeit time, dauer interval, faktor double precision, bezahlt boolean, merkmale jsonb, stichworte text[],
    status zustand, datei bytea, locked_at timestamptz);
  CREATE TABLE protokoll (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text NOT NULL);
  SELECT kern_seal_table('belege', 'locked_at');
  SELECT kern_seal_table('protokoll');
`;
const VOLL = `4.25, '2026-01-31', '2026-01-31 23:30:00+01', '08:15', '1 day 02:00', 0.1, true, '{"b": [1, "ä"], "a": null}', '{rot,"grün blau"}', 'gebucht'`;
const LEER = "NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL";
const datei = Buffer.from("%PDF-1.7 Rechnung 4711 \u0000ÿ");
const hex = datei.toString("hex");

const sortiert = (befunde: Befund[]) => befunde.map((b) => `${b.art} ${b.tabelle} ${b.zeile}: ${b.befund}`).sort();

describe.skipIf(!testUrl)("Umstellung eines Bestands auf Dokumente", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  /** Datenbank mit der Vorlage 0.3 und zwei versiegelten Tabellen */
  async function bestand(): Promise<void> {
    db = await testDatenbank("kern");
    sql = db.sql;
    await db.migrieren(VORLAGE_0_3);
    await sql.unsafe(TABELLEN);
  }
  const beleg = (nummer: string, betrag: number, rest = `${LEER}, NULL`) => db.festgeschrieben("belege", `'${nummer}', ${betrag}, ${rest}`);
  const umstellen = (davor = "SELECT 1") =>
    db.migrieren([`SELECT set_config('kern.actor', 'system:migration', true)`, davor, umstellungSql({ praefix: "kern" })].join(ANWEISUNGSGRENZE));

  afterEach(() => db?.schliessen());

  it("legt je altem Siegel seinen Text als Format 0 ab, stellt keins neu aus und lässt jeden Befund, wie er war", async () => {
    await bestand();
    const heil = await beleg("RE-1 „Müller“", 11900, `${VOLL}, '\\x${hex}'`);
    const kopie = await beleg("RE-2", 500, `${LEER}, '\\x${hex}'`);
    const geaendert = await beleg("RE-3", 3000);
    const geloescht = await beleg("RE-4", 4000);
    const offen = await beleg("RE-5", 5000);
    const spalten = await beleg("RE-6", 6000);
    // Nutzdaten, die wie ein Verweis auf einen Inhalt aussehen
    const wieVerweis = await beleg("RE-8", 8000, `NULL, NULL, NULL, NULL, NULL, NULL, NULL, '{"seal_content": "abc"}', NULL, NULL, NULL`);
    // Eine Spalte, die ältere Siegel nicht abdecken
    await sql`alter table belege add column notiz text`;
    const spaeter = await beleg("RE-7", 7000, `${LEER}, NULL, NULL, 'mit Notiz'`);
    const [zeile] = await db.mitAkteur("anna", (tx) => tx`insert into protokoll (text) values ('fest ab dem Einfügen') returning id`);
    await db.mitAkteur("anna", (tx) => tx`insert into belege (nummer, betrag_cent) values ('Entwurf', 1)`);
    await db.vorbei(async (tx) => {
      await tx`update belege set betrag_cent = 1 where id = ${geaendert}`;
      await tx`delete from belege where id = ${geloescht}`;
      await tx`update belege set locked_at = null where id = ${offen}`;
      await tx`update seals set columns = jsonb_build_object('belege', (columns -> 'belege') - 'betrag_cent') where row_id = ${spalten}`;
      await tx`insert into belege (nummer, betrag_cent, locked_at) values ('ohne Siegel', 8000, now())`;
    });
    const befundeDavor = sortiert(await db.befunde());
    expect(befundeDavor.map((b) => b.replace(/ [0-9a-f-]{36}:/, ":")).sort()).toEqual([
      "siegel belege: Festgeschrieben, aber ohne Siegel",
      "siegel belege: Festschreibung aufgehoben",
      "siegel belege: Inhalt passt nicht zum Siegel",
      "siegel belege: Inhalt passt nicht zum Siegel",
      "siegel belege: Siegel weicht vom Eintrag im Audit-Log ab",
      "siegel belege: Versiegelter Datensatz fehlt",
    ]);
    const siegelDavor = await sql`select id, table_name, row_id, columns, digest, created_at from seals order by id`;

    // Die Textform hängt nicht an der Sitzung, in der die Migration läuft
    await umstellen("SET LOCAL TimeZone = 'Asia/Tokyo'; SET LOCAL bytea_output = 'escape'; SET LOCAL IntervalStyle = 'iso_8601'");

    expect(sortiert(await db.befunde())).toEqual(befundeDavor);
    expect(await sql`select id, table_name, row_id, columns, digest, created_at from seals order by id`).toEqual(siegelDavor);
    expect(await sql`select format, count(*)::int as anzahl from seals s join seal_documents d on d.seal_id = s.id group by format`).toEqual([
      { format: 0, anzahl: 9 },
    ]);

    // Der Text eines heilen Siegels: die Zeile unter dem Namen der Tabelle, die Datei nur als Verweis
    const d = await db.dokument(heil);
    expect(Object.keys(JSON.parse(d.body))).toEqual(["belege"]);
    expect(JSON.parse(d.body).belege).toMatchObject({
      nummer: "RE-1 „Müller“",
      betrag_cent: 11900,
      satz: 4.25,
      erfasst_am: "2026-01-31T22:30:00+00:00",
      dauer: "1 day 02:00:00",
    });
    expect(JSON.parse(d.body).belege).not.toHaveProperty("notiz");
    expect(JSON.parse((await db.dokument(spaeter)).body).belege).toMatchObject({ notiz: "mit Notiz" });
    expect(d.body).not.toContain(hex);
    expect(await sql`select content from seal_contents`).toEqual([{ content: datei }]);
    expect(JSON.parse((await db.dokument(wieVerweis)).body).belege.merkmale).toEqual({ seal_content: "abc" });
    // Ohne die Funktionen des Kerns nachgerechnet: Verweis im Text durch den Inhalt ersetzt, dann SHA-256
    const nachgerechnet = await sql`
      select s.row_id, encode(sha256(convert_to(replace(d.body, format('"datei": "%s"', c.sha256), format('"datei": %s', to_jsonb(c.content))), 'UTF8')), 'hex') = s.digest as stimmt
        from seals s join seal_documents d on d.seal_id = s.id cross join seal_contents c where s.row_id in ${sql([heil, kopie])}`;
    expect(nachgerechnet.map((n) => n.stimmt)).toEqual([true, true]);
    const [ohneDatei] = await sql`
      select count(*)::int as anzahl from seals s join seal_documents d on d.seal_id = s.id
       where encode(sha256(convert_to(d.body, 'UTF8')), 'hex') = s.digest`;
    expect(ohneDatei!.anzahl).toBe(9 - 2 - 4); // ohne die zwei mit Datei und die vier, die vorher schon gebrochen waren

    // Ein gebrochenes Siegel trägt den Stand bei der Umstellung, eine fehlende Zeile das leere Dokument
    expect(JSON.parse((await db.dokument(geaendert)).body).belege.betrag_cent).toBe(1);
    expect((await db.dokument(geloescht)).body).toBe("{}");
    expect(JSON.parse((await db.dokument(zeile!.id)).body)).toEqual({ protokoll: { id: zeile!.id, text: "fest ab dem Einfügen" } });

    const [hinweis] = await sql`select actor, table_name, action, new_value from audit_log order by seq desc limit 1`;
    expect(hinweis).toMatchObject({ actor: "system:migration", table_name: "seal_documents", action: "INSERT", new_value: { anzahl: 9 } });
    expect(hinweis!.new_value.hinweis).toMatch(/Kein Siegel wurde neu ausgestellt/);
    expect(await sql`select table_name, format, builder, content_paths from seal_formats order by 1, 2`).toEqual([
      { table_name: "belege", format: 0, builder: "kern_doc_belege_0", content_paths: ['$."belege"."datei"'] },
      { table_name: "belege", format: 1, builder: "kern_doc_belege_1", content_paths: ['$."datei"'] },
      { table_name: "protokoll", format: 0, builder: "kern_doc_protokoll_0", content_paths: [] },
      { table_name: "protokoll", format: 1, builder: "kern_doc_protokoll_1", content_paths: [] },
    ]);
    expect(await sql`select to_regproc('kern_seal_digest') as digest, to_regproc('kern_columns') as columns`).toEqual([{ digest: null, columns: null }]);
    // Die Anmeldungen stehen im Audit-Log; die Tabelle, die danach niemand mehr liest, ist entfernt
    expect(await sql`select to_regclass('sealed_tables') as tabelle`).toEqual([{ tabelle: null }]);
    expect(await sql`select count(*)::int as anzahl from audit_log where table_name = 'sealed_tables' and action = 'INSERT'`).toEqual([{ anzahl: 2 }]);
  });

  it("lässt danach auch Tabelle und Spalten des Bestands umbenennen; neue Siegel bekommen Format 1, die Sperren halten", async () => {
    await bestand();
    const alt = await beleg("RE-1", 11900, `${VOLL}, '\\x${hex}'`);
    const [entwurf] = await db.mitAkteur("anna", (tx) => tx`insert into belege (nummer, betrag_cent) values ('Entwurf', 1) returning id`);
    const [zeile] = await db.mitAkteur("anna", (tx) => tx`insert into protokoll (text) values ('alt') returning id`);
    await umstellen();
    expect(await db.befunde()).toEqual([]);

    await db.migrieren(`
      SELECT kern_migration_begin();
      ALTER TABLE belege RENAME COLUMN betrag_cent TO brutto_cent;
      ALTER TABLE belege RENAME COLUMN datei TO scan;
      ALTER TABLE belege RENAME COLUMN locked_at TO fest_am;
      ALTER TABLE belege RENAME TO eingangsbelege;
      ALTER TABLE protokoll RENAME TO journal;
      SELECT kern_migration_check();
    `);
    expect(await db.befunde()).toEqual([]);

    await expect(sql`update eingangsbelege set brutto_cent = 1 where id = ${alt}`).rejects.toThrow(/ist festgeschrieben/);
    await expect(sql`delete from eingangsbelege where id = ${alt}`).rejects.toThrow(/ist festgeschrieben/);
    await expect(sql`update journal set text = 'neu' where id = ${zeile!.id}`).rejects.toThrow(/darf nur ergänzt werden/);
    await db.mitAkteur("anna", (tx) => tx`update eingangsbelege set brutto_cent = 250 where id = ${entwurf!.id}`);
    await db.mitAkteur("anna", (tx) => tx`update eingangsbelege set fest_am = '2026-05-01 09:00:00+00' where id = ${entwurf!.id}`);
    const neu = await db.dokument(entwurf!.id);
    expect(neu).toMatchObject({ table_name: "belege", format: 1 });
    expect(JSON.parse(neu.body)).toMatchObject({ id: entwurf!.id, nummer: "Entwurf", betrag_cent: 250, datei: null, locked_at: "2026-05-01T09:00:00+00:00" });
    const [eintrag] = await db.mitAkteur("anna", (tx) => tx`insert into journal (text) values ('neu') returning id`);
    expect(await db.dokument(eintrag!.id)).toMatchObject({ table_name: "protokoll", format: 1 });
    expect(await db.befunde()).toEqual([]);

    // Der Abgleich sieht auch bei einem Siegel aus dem Bestand auf die umbenannte Tabelle
    await db.vorbei(async (tx) => {
      await tx`update eingangsbelege set brutto_cent = 1 where id = ${alt}`;
      await tx`update journal set text = 'geändert' where id = ${zeile!.id}`;
    });
    expect(sortiert(await db.befunde())).toEqual([
      `abgleich belege ${alt}: Tabellen weichen vom Dokument ab`,
      `abgleich protokoll ${zeile!.id}: Tabellen weichen vom Dokument ab`,
    ]);
    await db.vorbei((tx) => tx`update eingangsbelege set brutto_cent = 11900, scan = ${Buffer.from("untergeschoben")} where id = ${alt}`);
    expect(sortiert(await db.befundeZu("belege"))).toEqual([`abgleich belege ${alt}: Tabellen weichen vom Dokument ab`]);
  });

  // Neben einer Datei steht oft ihr SHA-256 als Text. Im Text eines alten Siegels sieht er aus wie der Verweis auf die
  // Datei; wieder eingesetzt wird beim Nachrechnen nur, was das Format als Verweis nennt.
  it("rechnet ein altes Siegel auch nach, wenn neben der Datei ihr SHA-256 als Text steht: eingesetzt wird nur der Verweis des Formats", async () => {
    await bestand();
    await sql`alter table belege add column pruefsumme text`;
    const sha = createHash("sha256").update(datei).digest("hex");
    const id = await beleg("RE-1", 11900, `${LEER}, '\\x${hex}', NULL, '${sha}'`);
    expect(await db.befunde()).toEqual([]);
    const [alt] = await sql`select digest from seals where row_id = ${id}`;

    await umstellen();

    expect(await db.befunde()).toEqual([]);
    const d = await db.dokument(id);
    expect(JSON.parse(d.body).belege).toMatchObject({ datei: sha, pruefsumme: sha });
    // Ohne die Funktionen des Kerns nachgerechnet: nur die Datei wieder eingesetzt, wie Postgres sie als Text schreibt
    const text = d.body.replace(`"datei": "${sha}"`, `"datei": "\\\\x${hex}"`);
    expect(createHash("sha256").update(text, "utf8").digest("hex")).toBe(alt!.digest);
    // Die Prüfsumme bleibt ein Wert der Zeile wie jeder andere
    await db.vorbei((tx) => tx`update belege set pruefsumme = ${"0".repeat(64)} where id = ${id}`);
    expect(sortiert(await db.befunde())).toEqual([`abgleich belege ${id}: Tabellen weichen vom Dokument ab`]);
  });

  // 0.3 versiegelte jede Tabelle, deren Trigger-Namen sich nach dem Kürzen auf 63 Bytes noch unterscheiden
  it("stellt auch einen Bestand um, dessen Tabellenname für den üblichen Namen der Dokumentfunktion zu lang ist", async () => {
    await bestand();
    const lang = `kassenbuch_${"x".repeat(43)}`; // 54 Bytes
    await sql.unsafe(`
      CREATE TABLE ${lang} (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('${lang}', 'locked_at');
    `);
    const alt = await db.festgeschrieben(lang, "100");
    await umstellen();
    const neu = await db.festgeschrieben(lang, "200");
    expect(await db.dokument(alt)).toMatchObject({ table_name: lang, format: 0 });
    expect(await db.dokument(neu)).toMatchObject({ table_name: lang, format: 1 });
    const formate =
      await sql`select format, builder, to_regprocedure(format('%I(uuid)', builder)) is not null as da from seal_formats where table_name = ${lang} order by 1`;
    expect(formate.map((f) => [f.format, Buffer.byteLength(f.builder) <= 63, f.da])).toEqual([
      [0, true, true],
      [1, true, true],
    ]);
    expect(new Set(formate.map((f) => f.builder)).size).toBe(2);
    expect(await db.befunde()).toEqual([]);
    await db.vorbei((tx) => tx.unsafe(`update ${lang} set betrag_cent = 1`));
    expect(sortiert(await db.befunde())).toEqual(
      [`abgleich ${lang} ${alt}: Tabellen weichen vom Dokument ab`, `abgleich ${lang} ${neu}: Tabellen weichen vom Dokument ab`].sort(),
    );
  });

  // Die Tabelle der Sperre für Migrationen lebt bis zum Ende der Transaktion; ohne eine bliebe die Datenbank halb umgestellt
  it("stellt auch in einer Transaktion um, in der vorher schon Einträge ins Audit-Log gingen", async () => {
    // Wie bei einer neuen Installation, deren Migrationen alle in einer Transaktion laufen: Der Kopf der Kette steht bis
    // zum Commit hinter dem Audit-Log, und der Befund daran darf die Sperre nicht auslösen
    await bestand();
    await beleg("RE-1", 100);
    await umstellen("INSERT INTO protokoll (text) VALUES ('aus einer früheren Migration')");
    expect(await db.befunde()).toEqual([]);
  });

  it("bricht ab, bevor sie etwas ändert, wenn ihre Anweisungen einzeln ohne Transaktion laufen; in einer läuft sie danach durch", async () => {
    await bestand();
    const alt = await beleg("RE-1", 100);
    const einzeln = async () => {
      for (const anweisung of umstellungSql({ praefix: "kern" }).split(ANWEISUNGSGRENZE)) await sql.unsafe(anweisung);
    };
    await expect(einzeln()).rejects.toThrow(/Die Umstellung braucht eine Transaktion um alle ihre Anweisungen/);
    const stand = await sql`
      select to_regclass('seal_documents') as dokumente, to_regproc('kern_seal_digest') is not null as alt,
             (select count(*)::int from information_schema.columns where table_name = 'seals' and column_name = 'format') as format`;
    expect(stand).toEqual([{ dokumente: null, alt: true, format: 0 }]);
    expect(await db.befunde()).toEqual([]);
    await umstellen();
    expect(await db.dokument(alt)).toMatchObject({ format: 0 });
    expect(await db.befunde()).toEqual([]);
  });

  it("bricht ab und ändert nichts, wenn die Anmeldung einer Tabelle nicht zum Audit-Log passt oder ihr Siegel-Trigger fehlt", async () => {
    await bestand();
    await beleg("RE-1", 100);
    await sql`drop trigger belege_seal on belege`;
    await expect(umstellen()).rejects.toThrow(/Zur versiegelten Tabelle belege fehlt der Siegel-Trigger/);

    // Angriff: Die Tabelle an den Triggern vorbei aus der Prüfung genommen; ihre Siegel prüfte danach niemand mehr
    await db.vorbei((tx) => tx`delete from sealed_tables where table_name = 'belege'`);
    await expect(umstellen()).rejects.toThrow(/Die Anmeldung der versiegelten Tabelle belege passt nicht zum Audit-Log; das ist vor der Umstellung zu klären/);
    expect(await sql`select to_regclass('seal_documents') as dokumente, to_regproc('kern_seal_digest') is not null as alt`).toEqual([
      { dokumente: null, alt: true },
    ]);
  });

  // Die Umstellung baut die Sperre aus sealed_tables.locked_column neu. Eine dort untergeschobene Spalte machte aus
  // „fest ab dem Einfügen“ ein „fest ab dem Setzen der Spalte“: Neue Zeilen blieben ohne Siegel.
  it("Angriff: bricht ab, wenn die Spalte zum Festschreiben in sealed_tables an den Triggern vorbei geändert wurde", async () => {
    await bestand();
    await sql`alter table protokoll add column erledigt_am timestamptz`;
    await db.vorbei((tx) => tx`update sealed_tables set locked_column = 'erledigt_am' where table_name = 'protokoll'`);
    await expect(umstellen()).rejects.toThrow(
      /Die Anmeldung der versiegelten Tabelle protokoll passt nicht zum Audit-Log; das ist vor der Umstellung zu klären/,
    );
    expect(await sql`select to_regclass('seal_documents') as dokumente, to_regproc('kern_seal_digest') is not null as alt`).toEqual([
      { dokumente: null, alt: true },
    ]);
  });

  // Bis 0.3 nannten auch die Funktionen von Audit-Log und Sperren ihre Tabellen ohne Schema; die Umstellung legt sie neu an
  it("Angriff: nach der Umstellung schreibt keine temporäre Tabelle audit_log am Audit-Log vorbei, und die App braucht dort nur SELECT", async () => {
    await bestand();
    await umstellen();
    const funktionen = await sql<{ name: string; suchpfad: string[] | null; eigentuemer: boolean }[]>`
      select p.oid::regprocedure::text as name, p.proconfig as suchpfad, p.prosecdef as eigentuemer
        from pg_proc p where p.pronamespace = 'public'::regnamespace and starts_with(p.proname, 'kern_') order by 1`;
    expect(funktionen.filter((f) => !f.suchpfad?.includes("search_path=pg_catalog, pg_temp")).map((f) => f.name)).toEqual([]);
    const eigentuemer = funktionen.filter((f) => f.eigentuemer).map((f) => f.name);
    expect(eigentuemer).toEqual(["kern_audit()", "kern_audit_chain_head()", "kern_seal()"]);
    const app = await db.appRolle(["belege"]);
    for (const funktion of eigentuemer) {
      expect(await sql`select has_function_privilege(${app}, ${funktion}, 'EXECUTE') as darf`).toEqual([{ darf: false }]);
    }
    const id = await db.alsRolle(app, async (tx) => {
      await tx`discard plans`;
      await tx`create temp table audit_log (actor text, table_name text, row_id text, action text, old_value jsonb, new_value jsonb) on commit drop`;
      const [zeile] = await tx`insert into belege (nummer, betrag_cent, datei, locked_at) values ('RE-9', 900, '\\x01', now()) returning id`;
      return zeile!.id as string;
    });
    expect(await sql`select format from seals where row_id = ${id}`).toEqual([{ format: 1 }]);
    expect(await sql`select action from public.audit_log where table_name = 'belege' and row_id = ${id}`).toEqual([{ action: "INSERT" }]);
    expect(await db.befunde()).toEqual([]);
  });

  // Die Spaltenliste eines alten Siegels vergleicht die Prüfung mit seinem Eintrag in der Kette; wenig Stack wie in
  // haertung.test.ts statt einer Tiefe, die von der Plattform abhängt
  it("Angriff: ein altes Siegel, an dessen Spaltenliste die Prüfung scheitert, ist ein Befund und legt die übrigen nicht lahm", async () => {
    await bestand();
    const alt = await beleg("RE-1", 100);
    await umstellen();
    await sql.unsafe(`
      CREATE TABLE pegel (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stand_cm integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('pegel', 'locked_at');
    `);
    const pegel = await db.festgeschrieben("pegel", "120");
    await db.vorbei(async (tx) => {
      await tx.unsafe(`update seals set columns = (repeat('[', 3000) || repeat(']', 3000))::jsonb where row_id = '${alt}'`);
      await tx`update pegel set stand_cm = 1 where id = ${pegel}`;
    });
    const befunde = await sql.begin(async (tx) => {
      await tx`set local max_stack_depth = '200kB'`;
      return tx<Befund[]>`select art, tabelle, zeile, befund from kern_integrity_problems(100)`;
    });
    expect(sortiert(befunde)).toEqual([
      `abgleich pegel ${pegel}: Tabellen weichen vom Dokument ab`,
      `siegel belege ${alt}: Prüfung des Siegels gegen das Audit-Log scheitert: stack depth limit exceeded`,
    ]);
  });
});
