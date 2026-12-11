import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { ANWEISUNGSGRENZE, vorlageSql } from "./vorlage.ts";

/*
 * Härtung der Vorlage gegen eine Sitzung mit SQL-Zugang: Namen ohne Schema, die eine temporäre Tabelle überdecken könnte,
 * Rechte, mit denen die Trigger schreiben, Einstellungen und Zeitpunkte der Sitzung im Audit-Log und Zeilen, an denen die
 * Prüfung scheitert. Gegen eine eigene Datenbank; ohne TEST_DATABASE_URL übersprungen. Jeder Test hat seine eigene Tabelle.
 */
describe.skipIf(!testUrl)("Härtung der Vorlage", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  beforeAll(async () => {
    db = await testDatenbank("kern");
    sql = db.sql;
    await db.migrieren(vorlageSql({ praefix: "kern" }));
  });

  afterAll(() => db?.schliessen());

  // Ein Angreifer kommt mit einer frischen Sitzung; eine Sitzung, die eine Funktion schon aufgerufen hat, hält ihren Plan
  // samt der Tabelle darin zwischengespeichert. Daher vor jedem Angriff mit temporärer Tabelle discard plans.

  // Läuft zuerst: Die übrigen Tests legen eigene Dokumentfunktionen an, die nicht zur Vorlage gehören
  it("legt jede Funktion der Vorlage mit festem Suchpfad an, auch die Dokumentfunktion des Standards", async () => {
    await sql.unsafe(`
      CREATE TABLE reisen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), ziel text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('reisen', 'locked_at');
    `);
    const funktionen = await sql<{ name: string; suchpfad: string[] | null; eigentuemer: boolean }[]>`
      select p.oid::regprocedure::text as name, p.proconfig as suchpfad, p.prosecdef as eigentuemer
        from pg_proc p where p.pronamespace = 'public'::regnamespace and starts_with(p.proname, 'kern_') order by 1`;
    expect(funktionen.length).toBeGreaterThan(25);
    expect(funktionen.filter((f) => !f.suchpfad?.includes("search_path=pg_catalog, pg_temp")).map((f) => f.name)).toEqual([]);
    expect(funktionen.filter((f) => f.eigentuemer).map((f) => f.name)).toEqual(["kern_audit()", "kern_audit_chain_head()", "kern_seal()"]);
  });

  it("Angriff: eine temporäre Tabelle audit_log nimmt dem Audit-Log keinen Eintrag", async () => {
    await sql.unsafe("CREATE TABLE notizen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text NOT NULL); SELECT kern_audit_table('notizen')");
    const app = await db.appRolle(["notizen"]);
    await db.alsRolle(app, async (tx) => {
      await tx`discard plans`;
      await tx`create temp table audit_log (actor text, table_name text, row_id text, action text, old_value jsonb, new_value jsonb) on commit drop`;
      const [zeile] = await tx`insert into notizen (text) values ('Termin') returning id`;
      await tx`update notizen set text = 'Termin verschoben' where id = ${zeile!.id}`;
    });
    expect(await sql`select action, new_value ->> 'text' as text from public.audit_log where table_name = 'notizen' order by seq`).toEqual([
      { action: "INSERT", text: "Termin" },
      { action: "UPDATE", text: "Termin verschoben" },
    ]);
    expect(await db.befunde()).toEqual([]);
  });

  it("Angriff: eine temporäre Tabelle seal_formats versiegelt neue Zeilen nicht mit einem älteren Format", async () => {
    await sql.unsafe(`
      CREATE TABLE auftraege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('auftraege', 'locked_at');
      ALTER TABLE auftraege ADD COLUMN notiz text;
      SELECT kern_seal_format('auftraege');
    `);
    const app = await db.appRolle(["auftraege"]);
    const id = await db.alsRolle(app, async (tx) => {
      // Format 1 deckt die Notiz nicht ab
      await tx`discard plans`;
      await tx`create temp table seal_formats on commit drop as select * from public.seal_formats where table_name = 'auftraege' and format = 1`;
      const [zeile] = await tx`insert into auftraege (betrag_cent, notiz, locked_at) values (500, 'bar bezahlt', now()) returning id`;
      return zeile!.id as string;
    });
    expect((await db.dokument(id)).format).toBe(2);
    expect(await db.befundeZu("auftraege")).toEqual([]);
  });

  it("Angriff: eine temporäre Tabelle seal_formats hebt die fortlaufende Formatnummer nicht auf", async () => {
    await sql.unsafe(`
      CREATE TABLE vertraege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), partner text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('vertraege', 'locked_at');
    `);
    await expect(
      sql.begin(async (tx) => {
        await tx`discard plans`;
        // Läse die Regel diese Tabelle, wäre 2147483647 das nächste Format und bliebe für immer das neueste
        await tx`create temp table seal_formats (table_name text, format integer) on commit drop`;
        await tx`insert into seal_formats values ('vertraege', 2147483646)`;
        await tx`insert into public.seal_formats (table_name, format, builder) values ('vertraege', 2147483647, 'kern_doc_vertraege_1')`;
      }),
    ).rejects.toThrow("Formate der Art vertraege zählen fortlaufend, das nächste ist 2");
  });

  it("die App schreibt mit nur SELECT auf Audit-Log und Siegeln fest, auch mit Binärdaten, und die Prüfung bleibt ohne Befund", async () => {
    await sql.unsafe(`
      CREATE TABLE quittungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, datei bytea, locked_at timestamptz);
      SELECT kern_seal_table('quittungen', 'locked_at');
    `);
    const app = await db.appRolle(["quittungen"]);
    const id = await db.alsRolle(app, async (tx) => {
      const [zeile] = await tx`insert into quittungen (betrag_cent, datei) values (1190, '\\x255044462d') returning id`;
      await tx`update quittungen set locked_at = now() where id = ${zeile!.id}`;
      return zeile!.id as string;
    });
    expect((await db.dokument(id)).format).toBe(1);
    expect(await sql`select count(*)::int as n from seal_contents where content = '\\x255044462d'`).toEqual([{ n: 1 }]);
    expect(await db.alsRolle(app, (tx) => tx`select art, tabelle, befund from kern_integrity_problems(100)`)).toEqual([]);
  });

  it("Angriff: die App hängt die Trigger-Funktionen, die mit den Rechten des Eigentümers laufen, nicht an eine eigene Tabelle", async () => {
    const app = await db.appRolle([]);
    for (const funktion of ["kern_audit()", "kern_seal('reisen')", "kern_audit_chain_head()"]) {
      await expect(
        db.alsRolle(app, async (tx) => {
          await tx`create temp table kopie (id uuid, seq bigint, row_hash bytea) on commit drop`;
          await tx.unsafe(`create trigger kopie_t after insert on pg_temp.kopie for each row execute function public.${funktion}`);
        }),
      ).rejects.toThrow(/permission denied for function/);
    }
  });

  it("Angriff: Einstellungen der Sitzung ändern nicht, was das Audit-Log festhält", async () => {
    await sql.unsafe(`
      CREATE TABLE messungen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), wert double precision NOT NULL, dauer interval NOT NULL,
        zeitraum tstzrange NOT NULL, roh bytea NOT NULL);
      SELECT kern_audit_table('messungen');
    `);
    const app = await db.appRolle(["messungen"]);
    const schreibe = (einstellungen: string) =>
      db.alsRolle(app, async (tx) => {
        await tx.unsafe(einstellungen);
        const [zeile] = await tx`insert into messungen (wert, dauer, zeitraum, roh)
          values (1234.5678, '1 day 2 hours', '[2026-01-02 10:00+00, 2026-03-04 12:00+00)', '\\x00ff') returning id`;
        return zeile!.id as string;
      });
    // Jede Rolle darf diese Einstellungen setzen; kern_audit() schreibt mit den Rechten des Eigentümers.
    // extra_float_digits = -15 hielte 1234.5678 als 1000 fest.
    const verstellt = await schreibe(
      "set local extra_float_digits = -15; set local DateStyle = 'SQL, DMY'; set local IntervalStyle = 'sql_standard'; set local bytea_output = 'escape'; set local TimeZone = 'America/New_York'",
    );
    const ueblich = await schreibe("set local TimeZone = 'Europe/Berlin'");
    const eintraege = await sql<{ row_id: string; werte: Record<string, unknown> }[]>`
      select row_id, new_value - 'id' as werte from audit_log where table_name = 'messungen' order by seq`;
    expect(eintraege.map((e) => e.row_id)).toEqual([verstellt, ueblich]);
    expect(eintraege[0]!.werte).toEqual(eintraege[1]!.werte);
    expect(eintraege[0]!.werte.wert).toBe(1234.5678);
  });

  it("Angriff: lc_monetary der Sitzung ändert nicht, was Audit-Log und Dokument zu einem Geldbetrag festhalten", async (ctx) => {
    // ja_JP schreibt Geld ohne Nachkommastellen, 1234,57 stünde als ￥123,457 da. Das Image postgres hat nur C und en_US,
    // die Geld gleich schreiben; die CI legt ja_JP an (ci.yml), lokal der Befehl unter „SQL-Tests“ im Skill checks
    const locale = await sql`select set_config('lc_monetary', 'ja_JP.UTF-8', true)`.then(
      () => true,
      () => false,
    );
    if (!locale) {
      if (process.env.CI) throw new Error("Locale ja_JP.UTF-8 fehlt im Postgres der CI");
      ctx.skip("Locale ja_JP.UTF-8 fehlt im Postgres: localedef --no-archive -i ja_JP -c -f UTF-8 ja_JP.UTF-8");
    }
    await sql.unsafe(`
      CREATE TABLE kassenbons (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag money NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('kassenbons', 'locked_at');
    `);
    const app = await db.appRolle(["kassenbons"]);
    const id = await db.alsRolle(app, async (tx) => {
      await tx`set local lc_monetary = 'C'`;
      const [zeile] = await tx`insert into kassenbons (betrag) values ('1234.57') returning id`;
      // Jede Rolle darf lc_monetary setzen; kern_audit() und die Dokumentfunktion schreiben mit fester Textform
      await tx`set local lc_monetary = 'ja_JP.UTF-8'`;
      await tx`update kassenbons set locked_at = now() where id = ${zeile!.id}`;
      return zeile!.id as string;
    });
    expect(
      await sql`select action, old_value ->> 'betrag' as alt, new_value ->> 'betrag' as neu from audit_log where table_name = 'kassenbons' order by seq`,
    ).toEqual([
      { action: "INSERT", alt: null, neu: "$1,234.57" },
      { action: "UPDATE", alt: "$1,234.57", neu: "$1,234.57" },
    ]);
    expect(JSON.parse((await db.dokument(id)).body).betrag).toBe("$1,234.57");
    expect(await db.befundeZu("kassenbons")).toEqual([]);
  });

  it("Angriff: eine früh geöffnete Transaktion datiert Eintrag und Siegel nicht vor ihre Vorgänger zurück", async () => {
    await sql.unsafe(`
      CREATE TABLE vermerke (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('vermerke', 'locked_at');
    `);
    const app = await db.appRolle(["vermerke"]);
    const [vorher] = await sql`select (select max(seq) from audit_log) as seq, (select coalesce(max(id), 0) from seals) as siegel`;
    let begonnen!: () => void;
    let weiter!: () => void;
    const offen = new Promise<void>((ja) => (begonnen = ja));
    const freigabe = new Promise<void>((ja) => (weiter = ja));
    // now() steht mit dem Beginn dieser Transaktion fest; sie schreibt erst, nachdem eine spätere ihre Einträge abgeschlossen hat
    const spaeter = db.alsRolle(app, async (tx) => {
      begonnen();
      await freigabe;
      await tx`insert into vermerke (text, locked_at) values ('zurückdatiert', now())`;
    });
    await offen;
    await db.alsRolle(app, (tx) => tx`insert into vermerke (text, locked_at) values ('vorher geschrieben', now())`);
    weiter();
    await spaeter;
    // In SQL verglichen: Date in JavaScript kennt nur Millisekunden
    expect(
      await sql`
        select 'audit_log ' || seq as zurueck from (select seq, at < lag(at) over (order by seq) as frueher from audit_log where seq > ${vorher!.seq}) k where frueher
        union all
        select 'seals ' || id from (select id, created_at < lag(created_at) over (order by id) as frueher from seals where id > ${vorher!.siegel}) s where frueher`,
    ).toEqual([]);
    expect(await sql`select count(*)::int as n from seals where id > ${vorher!.siegel}`).toEqual([{ n: 2 }]);
  });

  it("datiert Eintrag und Siegel einer Anweisung, die auf die Sperre der Kette wartet, nicht vor die Einträge zurück, die vor ihr in die Kette kommen", async () => {
    await sql.unsafe(`
      CREATE TABLE aktenvermerke (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('aktenvermerke', 'locked_at');
    `);
    const app = await db.appRolle(["aktenvermerke"]);
    const [vorher] = await sql`select (select max(seq) from audit_log) as seq, (select coalesce(max(id), 0) from seals) as siegel`;
    let haelt!: () => void;
    let weiter!: () => void;
    const gesperrt = new Promise<void>((ja) => (haelt = ja));
    const freigabe = new Promise<void>((ja) => (weiter = ja));
    // Die erste Transaktion hält die Sperre der Kette und schreibt noch einmal, während die zweite Anweisung auf sie wartet
    const erste = db.alsRolle(app, async (tx) => {
      await tx`insert into aktenvermerke (text, locked_at) values ('hält die Sperre', now())`;
      haelt();
      await freigabe;
      await tx`insert into aktenvermerke (text, locked_at) values ('während des Wartens geschrieben', now())`;
    });
    await gesperrt;
    // Beginnt jetzt und wartet im Audit-Trigger; Eintrag und Siegel kommen erst nach denen der ersten in Kette und seals
    const zweite = db.alsRolle(app, (tx) => tx`insert into aktenvermerke (text, locked_at) values ('hat gewartet', now())`);
    let wartet = false;
    for (let versuch = 0; versuch < 500 && !wartet; versuch++) {
      const [sperren] = await sql`select count(*)::int as n from pg_locks
        where locktype = 'advisory' and not granted and database = (select oid from pg_database where datname = current_database())`;
      wartet = sperren!.n > 0;
      if (!wartet) await new Promise((weiterSo) => setTimeout(weiterSo, 10));
    }
    weiter();
    await Promise.all([erste, zweite]);
    expect(wartet).toBe(true);
    // In SQL verglichen: Date in JavaScript kennt nur Millisekunden
    expect(
      await sql`
        select 'audit_log ' || seq as zurueck from (select seq, at < lag(at) over (order by seq) as frueher from audit_log where seq > ${vorher!.seq}) k where frueher
        union all
        select 'seals ' || id from (select id, created_at < lag(created_at) over (order by id) as frueher from seals where id > ${vorher!.siegel}) s where frueher`,
    ).toEqual([]);
    expect(await sql`select count(*)::int as n from seals where id > ${vorher!.siegel}`).toEqual([{ n: 3 }]);
  });

  it("Angriff: eine Zeile, an der die Prüfung scheitert, ist ein Befund und legt die übrigen Zeilen und Arten nicht lahm", async () => {
    await sql.unsafe(`
      CREATE TABLE messwerte (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), daten json NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('messwerte', 'locked_at');
      CREATE TABLE pegel (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stand_cm integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('pegel', 'locked_at');
    `);
    const kaputt = await db.festgeschrieben("messwerte", `'{"a": 1}'`);
    await db.festgeschrieben("messwerte", `'{"a": 2}'`);
    const pegel = await db.festgeschrieben("pegel", "120");
    await db.vorbei(async (tx) => {
      // json nimmt \\u0000 an, jsonb nicht: Die Dokumentfunktion scheitert an dieser Zeile
      await tx.unsafe(`update messwerte set daten = '{"a": "\\u0000"}' where id = '${kaputt}'`);
      await tx`update pegel set stand_cm = 1 where id = ${pegel}`;
    });
    expect(await db.befunde()).toEqual([
      { art: "siegel", tabelle: "messwerte", zeile: kaputt, befund: "Prüfung der Zeile scheitert: unsupported Unicode escape sequence" },
      { art: "abgleich", tabelle: "pegel", zeile: pegel, befund: "Tabellen weichen vom Dokument ab" },
    ]);
  });

  it("Angriff: Einträge und Zeilen, an denen die Prüfung am Stack scheitert, sind Befunde und legen die übrigen nicht lahm", async () => {
    await sql.unsafe(`
      CREATE TABLE baeume (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), knoten jsonb NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('baeume', 'locked_at');
    `);
    const tief = await db.festgeschrieben("baeume", `(repeat('[', 3000) || repeat(']', 3000))::jsonb`);
    const flach = await db.festgeschrieben("baeume", `'[1]'`);
    await db.vorbei((tx) => tx`update baeume set knoten = '[2]' where id = ${flach}`);
    const eintraege = await sql<{ id: string }[]>`select id::text from audit_log where table_name = 'baeume' and row_id = ${tief} order by seq`;
    // Mit 2 MB Stack lässt sich jsonb bis zu einer Tiefe um 16 000 schreiben, die Prüfung ruft tiefer auf als die Trigger.
    // Hier mit wenig Stack nachgestellt, damit der Test nicht von der Plattform abhängt.
    const befunde = await sql.begin(async (tx) => {
      await tx`set local max_stack_depth = '200kB'`;
      return tx<{ art: string; tabelle: string; zeile: string; befund: string }[]>`
        select art, tabelle, zeile, befund from kern_integrity_problems(100) where tabelle in ('audit_log', 'baeume')`;
    });
    expect(befunde).toEqual([
      ...eintraege.map((e) => ({ art: "kette", tabelle: "audit_log", zeile: e.id, befund: "Prüfung des Eintrags scheitert: stack depth limit exceeded" })),
      { art: "siegel", tabelle: "baeume", zeile: tief, befund: "Prüfung der Zeile scheitert: stack depth limit exceeded" },
      { art: "abgleich", tabelle: "baeume", zeile: flach, befund: "Tabellen weichen vom Dokument ab" },
    ]);
  });

  // Die Pfade eines Formats wandelt die Prüfung in Text, um sie mit der Kette zu vergleichen und in die Prüfung je Zeile
  // einzusetzen; wie oben mit wenig Stack statt einer Länge, die von der Plattform abhängt
  it("Angriff: ein Format, an dessen Pfaden die Prüfung scheitert, ist ein Befund und legt die übrigen Arten nicht lahm", async () => {
    await sql.unsafe(`
      CREATE TABLE akten (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), datei bytea, locked_at timestamptz);
      SELECT kern_seal_table('akten', 'locked_at');
      SELECT kern_seal_format('akten', 'kern_doc_akten_1', ARRAY['$' || repeat('."a"', 3000)]);
      CREATE TABLE wasserstaende (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), stand_cm integer NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('wasserstaende', 'locked_at');
    `);
    const stand = await db.festgeschrieben("wasserstaende", "120");
    await db.vorbei((tx) => tx`update wasserstaende set stand_cm = 1 where id = ${stand}`);
    const befunde = await sql.begin(async (tx) => {
      await tx`set local max_stack_depth = '200kB'`;
      return tx<{ art: string; tabelle: string; zeile: string | null; befund: string }[]>`
        select art, tabelle, zeile, befund from kern_integrity_problems(100) where tabelle in ('seal_formats', 'akten', 'wasserstaende')`;
    });
    expect(befunde).toEqual([
      { art: "siegel", tabelle: "seal_formats", zeile: null, befund: "Prüfung der Formate scheitert: stack depth limit exceeded" },
      { art: "abgleich", tabelle: "wasserstaende", zeile: stand, befund: "Tabellen weichen vom Dokument ab" },
    ]);
  });

  it("legt die Vorlage in einem eigenen Schema an und findet ihre Tabellen und Funktionen ohne Suchpfad", async () => {
    const eigene = await testDatenbank("buch");
    try {
      await eigene.sql.unsafe("CREATE SCHEMA buch");
      await eigene.migrieren(["SET LOCAL search_path = pg_catalog", vorlageSql({ praefix: "buch", schema: "buch" })].join(ANWEISUNGSGRENZE));
      await eigene.sql.unsafe(`
        CREATE TABLE buch.posten (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, datei bytea, locked_at timestamptz);
        SET search_path = pg_catalog;
        SELECT buch.buch_seal_table('buch.posten', 'locked_at');
      `);
      await eigene.sql.begin(async (tx) => {
        await tx`set local search_path = pg_catalog`;
        await tx`select pg_catalog.set_config('buch.actor', 'anna', true)`;
        await tx`insert into buch.posten (betrag_cent, datei, locked_at) values (700, '\\x01', now())`;
      });
      expect(await eigene.sql`select art, tabelle, befund from buch.buch_integrity_problems(100)`).toEqual([]);
      expect(await eigene.sql`select count(*)::int as n from buch.seals`).toEqual([{ n: 1 }]);
    } finally {
      await eigene.schliessen();
    }
  });

  it("legt die Vorlage auch in einem Schema an, dessen Name ein Schlüsselwort von SQL ist", async () => {
    const eigene = await testDatenbank("kern");
    try {
      await eigene.sql.unsafe('CREATE SCHEMA "user"');
      await eigene.migrieren(vorlageSql({ praefix: "kern", schema: "user" }));
      await eigene.sql.unsafe(`
        CREATE TABLE "user".konten (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, locked_at timestamptz);
        SELECT "user".kern_seal_table('"user".konten', 'locked_at');
      `);
      await eigene.mitAkteur("anna", (tx) => tx`insert into "user".konten (name, locked_at) values ('Kasse', now())`);
      expect(await eigene.sql`select art, tabelle, befund from "user".kern_integrity_problems(100)`).toEqual([]);
      expect(await eigene.sql`select count(*)::int as n from "user".seals`).toEqual([{ n: 1 }]);
    } finally {
      await eigene.schliessen();
    }
  });
});
