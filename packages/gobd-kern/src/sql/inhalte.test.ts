import { createHash } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { vorlageSql } from "./vorlage.ts";

/*
 * Binärdaten stehen nicht im Dokument, sondern einmal unter ihrem SHA-256 in seal_contents (siegel.ts); welche Stellen
 * eines Dokuments so ein Verweis sind, steht am Format. Gegen eine eigene Datenbank, ohne TEST_DATABASE_URL übersprungen.
 */
describe.skipIf(!testUrl)("Inhalte unter ihrem SHA-256", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  const datei = Buffer.from("%PDF-1.7 Rechnung 4711 \u0000ÿ");
  const hex = datei.toString("hex");
  const verweis = createHash("sha256").update(datei).digest("hex");

  beforeAll(async () => {
    db = await testDatenbank("kern");
    sql = db.sql;
    await db.migrieren(vorlageSql({ praefix: "kern" }));
  });

  afterAll(() => db?.schliessen());

  it("legt einen Inhalt beim Festschreiben einmal ab; im Dokument steht nur der Verweis, und die Zeile lässt sich daraus aufbauen", async () => {
    await sql.unsafe(`
      CREATE TABLE scans (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, datei bytea, locked_at timestamptz);
      SELECT kern_seal_table('scans', 'locked_at');
    `);
    await db.mitAkteur("anna", (tx) => tx`insert into scans (name, datei) values ('Entwurf', ${Buffer.from("nie festgeschrieben")})`);
    const erste = await db.festgeschrieben("scans", `'a.pdf', '\\x${hex}'`);
    const kopie = await db.festgeschrieben("scans", `'kopie.pdf', '\\x${hex}'`);
    const ohne = await db.festgeschrieben("scans", "'leer', NULL");

    const d = await db.dokument(erste);
    expect(JSON.parse(d.body)).toEqual({ id: erste, name: "a.pdf", datei: verweis, locked_at: "2026-03-02T10:00:00+00:00" });
    expect(d.body).not.toContain(hex);
    expect(JSON.parse((await db.dokument(kopie)).body).datei).toEqual(verweis);
    expect(JSON.parse((await db.dokument(ohne)).body).datei).toBeNull();
    // Ein Entwurf hinterlässt nichts in der nur anhängbaren Ablage
    expect(await sql`select sha256, content from seal_contents`).toEqual([{ sha256: verweis, content: datei }]);
    expect(await sql`select format, content_paths from seal_formats where table_name = 'scans'`).toEqual([{ format: 1, content_paths: ['$."datei"'] }]);

    const [aufgebaut] = await sql`
      select jsonb_populate_record(null::scans, d.body::jsonb - 'datei') = (select t from (select id, name, null::bytea as datei, locked_at from scans) t where t.id = s.row_id) as zeile,
             (select c.content from seal_contents c where c.sha256 = d.body::jsonb ->> 'datei') = (select t.datei from scans t where t.id = s.row_id) as inhalt
        from seals s join seal_documents d on d.seal_id = s.id where s.row_id = ${erste}`;
    expect(aufgebaut).toEqual({ zeile: true, inhalt: true });
    expect(await db.befundeZu("scans")).toEqual([]);
  });

  it("Angriff: meldet eine an den Triggern vorbei geänderte Datei im Abgleich und einen gelöschten Inhalt in der Siegelprüfung", async () => {
    await sql.unsafe(`
      CREATE TABLE anlagen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), datei bytea, locked_at timestamptz);
      SELECT kern_seal_table('anlagen', 'locked_at');
    `);
    const andere = Buffer.from("zweite Datei");
    const getauscht = await db.festgeschrieben("anlagen", `'\\x${hex}'`);
    const verwaist = await db.festgeschrieben("anlagen", `'\\x${andere.toString("hex")}'`);
    await expect(sql`delete from seal_contents`).rejects.toThrow(/darf nur ergänzt werden/);
    await db.vorbei(async (tx) => {
      await tx`update anlagen set datei = ${Buffer.from("untergeschoben")} where id = ${getauscht}`;
      await tx`delete from seal_contents where content = ${andere}`;
    });
    expect(await db.befundeZu("anlagen")).toEqual([
      { art: "abgleich", tabelle: "anlagen", zeile: getauscht, befund: "Tabellen weichen vom Dokument ab" },
      { art: "siegel", tabelle: "anlagen", zeile: verwaist, befund: "Inhalt zum Dokument fehlt" },
    ]);
  });

  it("lehnt das Festschreiben ab, wenn eine eigene Dokumentfunktion auf einen Inhalt aus einer Kindzeile verweist, den die App nicht abgelegt hat", async () => {
    await sql.unsafe(`
      CREATE TABLE mails (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betreff text NOT NULL, locked_at timestamptz);
      CREATE TABLE anhaenge (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), mail_id uuid NOT NULL REFERENCES mails, datei bytea NOT NULL);
      CREATE FUNCTION kern_doc_mail(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC
        SELECT jsonb_build_object('id', m.id, 'betreff', m.betreff, 'locked_at', m.locked_at, 'anhaenge', coalesce((
                 SELECT jsonb_agg(jsonb_build_object('id', a.id, 'mail_id', a.mail_id, 'datei', encode(sha256(a.datei), 'hex')) ORDER BY a.id)
                   FROM anhaenge a WHERE a.mail_id = m.id), '[]'::jsonb))
          FROM mails m WHERE m.id = $1;
      END;
      SELECT kern_seal_table('mails', 'locked_at', 'kern_doc_mail', ARRAY['$.anhaenge[*].datei']);
    `);
    const anhang = Buffer.from("Anhang zur Mail");
    const erwartet = createHash("sha256").update(anhang).digest("hex");
    const [mail] = await db.mitAkteur("anna", (tx) => tx`insert into mails (betreff) values ('Rechnung') returning id`);
    await db.mitAkteur("anna", (tx) => tx`insert into anhaenge (mail_id, datei) values (${mail!.id}, ${anhang})`);
    const festschreiben = (tx: postgres.TransactionSql) => tx`update mails set locked_at = '2026-03-02 10:00:00+00' where id = ${mail!.id}`;
    await expect(db.mitAkteur("anna", festschreiben)).rejects.toThrow(new RegExp(`verweist auf den Inhalt ${erwartet}, der nicht in seal_contents liegt`));
    expect(await sql`select 1 from seals where row_id = ${mail!.id}`).toEqual([]);

    await db.mitAkteur("anna", async (tx) => {
      await tx`insert into seal_contents (content) select datei from anhaenge where mail_id = ${mail!.id} on conflict do nothing`;
      await festschreiben(tx);
    });
    expect(JSON.parse((await db.dokument(mail!.id)).body).anhaenge).toEqual([expect.objectContaining({ datei: erwartet })]);
    expect(await db.befundeZu("mails")).toEqual([]);
    // Angriff: Der Inhalt der Kindzeile verschwindet an den Triggern vorbei aus der Ablage
    await db.vorbei((tx) => tx`delete from seal_contents where sha256 = ${erwartet}`);
    expect(await db.befundeZu("mails")).toEqual([{ art: "siegel", tabelle: "mails", zeile: mail!.id, befund: "Inhalt zum Dokument fehlt" }]);
  });

  // Ein Verweis ist, was das Format als Verweis nennt, nicht was so aussieht: Nutzdaten dürfen jede Form haben
  it("versiegelt Nutzdaten, die wie ein Verweis aussehen, als das, was sie sind", async () => {
    await sql.unsafe(`
      CREATE TABLE formulare (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), antwort jsonb, pruefsumme text, datei bytea, locked_at timestamptz);
      SELECT kern_seal_table('formulare', 'locked_at');
    `);
    const antwort = { seal_content: "abc", tief: [{ seal_content: verweis }], datei: "f".repeat(64) };
    const id = await db.festgeschrieben("formulare", `'${JSON.stringify(antwort)}', '${"e".repeat(64)}', NULL`);
    expect(JSON.parse((await db.dokument(id)).body)).toEqual({ id, antwort, pruefsumme: "e".repeat(64), datei: null, locked_at: "2026-03-02T10:00:00+00:00" });
    expect(await db.befundeZu("formulare")).toEqual([]);
  });

  it("nimmt als Stellen mit Verweisen nur gültige Pfade und nur zu einer eigenen Dokumentfunktion", async () => {
    await sql.unsafe(`
      CREATE TABLE fotos (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bild bytea, locked_at timestamptz);
      CREATE FUNCTION kern_doc_foto(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC SELECT jsonb_build_object('id', t.id, 'bild', encode(sha256(t.bild), 'hex'), 'locked_at', t.locked_at) FROM fotos t WHERE t.id = $1; END;
    `);
    await expect(sql`select kern_seal_table('fotos', 'locked_at', 'kern_doc_foto', ARRAY['bild['])`).rejects.toThrow(/jsonpath/);
    await expect(sql`select kern_seal_table('fotos', 'locked_at', NULL, ARRAY['$.bild'])`).rejects.toThrow(
      /Der Standard nennt seine Verweise selbst; contents gehört zu einer eigenen Dokumentfunktion/,
    );
    expect(await sql`select 1 from seal_formats where table_name = 'fotos'`).toEqual([]);
  });

  // Ein Pfad mit Filter, Methode oder strict kann an einem Dokument scheitern; ein Pfad aus Schlüsseln und [*] nicht
  it("nimmt als Verweis nur Pfade aus Schlüsseln und [*] an, auch bei einem INSERT an der Anmeldung vorbei", async () => {
    await sql.unsafe(`
      CREATE TABLE fristen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), tag date NOT NULL, datei bytea, locked_at timestamptz);
      CREATE FUNCTION kern_doc_fristen(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC SELECT jsonb_build_object('id', t.id, 'tag', t.tag, 'datei', encode(sha256(t.datei), 'hex'), 'locked_at', t.locked_at) FROM fristen t WHERE t.id = $1; END;
    `);
    const pfade = ['$ ? (@.tag.datetime() < "2030-01-01".datetime()).datei', "strict $.datei", "$.dateien[0]", "$.datei.type()", "$.**.datei", "$.*", "$"];
    for (const pfad of pfade) {
      await expect(sql`select kern_seal_table('fristen', 'locked_at', 'kern_doc_fristen', ${[pfad]})`, pfad).rejects.toThrow(
        /Ein Verweis auf Inhalte ist ein Pfad aus Schlüsseln und \[\*\]/,
      );
    }
    expect(await sql`select tgname from pg_trigger where tgrelid = 'fristen'::regclass and not tgisinternal`).toEqual([]);
    await sql`select kern_seal_table('fristen', 'locked_at', 'kern_doc_fristen', ARRAY['$.datei', '$."an hang"[*].datei'])`;
    await expect(
      sql`insert into seal_formats (table_name, format, builder, content_paths) values ('fristen', 2, 'kern_doc_fristen', ARRAY['strict $.datei']::jsonpath[])`,
    ).rejects.toThrow(/Ein Verweis auf Inhalte ist ein Pfad aus Schlüsseln und \[\*\]/);
    expect(await sql`select format, content_paths from seal_formats where table_name = 'fristen'`).toEqual([
      { format: 1, content_paths: ['$."datei"', '$."an hang"[*]."datei"'] },
    ]);
  });

  // Sonst legte der Kern für neue Siegel still keinen Inhalt mehr ab und vermisste keinen
  it("lehnt ein weiteres Format mit eigener Dokumentfunktion ab, das die Verweise des Formats davor nicht wieder nennt", async () => {
    const funktion = (name: string) => `
      CREATE FUNCTION ${name}(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC SELECT jsonb_build_object('id', t.id, 'bild', encode(sha256(t.bild), 'hex'), 'locked_at', t.locked_at) FROM skizzen t WHERE t.id = $1; END;`;
    await sql.unsafe(`
      CREATE TABLE skizzen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bild bytea, locked_at timestamptz);
      ${funktion("kern_doc_skizze_2")}
      ${funktion("kern_doc_skizze_3")}
      SELECT kern_seal_table('skizzen', 'locked_at');
    `);
    await expect(sql`select kern_seal_format('skizzen', 'kern_doc_skizze_2')`).rejects.toThrow(/Das Format davor nennt Verweise auf Inhalte: contents angeben/);
    await sql`select kern_seal_format('skizzen', 'kern_doc_skizze_2', ARRAY['$.bild'])`;
    const bild = Buffer.from("Skizze");
    const id = await db.festgeschrieben("skizzen", `'\\x${bild.toString("hex")}'`);
    expect(await db.dokument(id)).toMatchObject({ format: 2 });
    expect(await sql`select content from seal_contents where sha256 = ${createHash("sha256").update(bild).digest("hex")}`).toEqual([{ content: bild }]);
    // Ausdrücklich ohne Verweise geht: Das Dokument trägt dann nur den SHA-256
    await sql`select kern_seal_format('skizzen', 'kern_doc_skizze_3', ARRAY[]::text[])`;
    expect(await sql`select format, content_paths from seal_formats where table_name = 'skizzen' order by 1`).toEqual([
      { format: 1, content_paths: ['$."bild"'] },
      { format: 2, content_paths: ['$."bild"'] },
      { format: 3, content_paths: [] },
    ]);
  });

  // Es zählt das Format direkt davor: Verweise, die erst ein späteres Format nennt (hier nach einer neuen bytea-Spalte),
  // verlangt der Kern wieder; hat eines sie ausdrücklich abgelegt, das nächste nicht
  it("verlangt die Verweise genau dann, wenn das Format direkt davor welche nennt", async () => {
    const funktion = (name: string) => `
      CREATE FUNCTION ${name}(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
      BEGIN ATOMIC SELECT jsonb_build_object('id', t.id, 'titel', t.titel, 'scan', encode(sha256(t.scan), 'hex'), 'locked_at', t.locked_at) FROM plaene t WHERE t.id = $1; END;`;
    await sql.unsafe(`
      CREATE TABLE plaene (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), titel text NOT NULL, locked_at timestamptz);
      SELECT kern_seal_table('plaene', 'locked_at');
      ALTER TABLE plaene ADD COLUMN scan bytea;
      SELECT kern_seal_format('plaene');
      ${funktion("kern_doc_plan_3")}
      ${funktion("kern_doc_plan_4")}
    `);
    await expect(sql`select kern_seal_format('plaene', 'kern_doc_plan_3')`).rejects.toThrow(/Das Format davor nennt Verweise auf Inhalte: contents angeben/);
    await sql`select kern_seal_format('plaene', 'kern_doc_plan_3', ARRAY[]::text[])`;
    await sql`select kern_seal_format('plaene', 'kern_doc_plan_4')`;
    expect(await sql`select format, content_paths from seal_formats where table_name = 'plaene' order by 1`).toEqual([
      { format: 1, content_paths: [] },
      { format: 2, content_paths: ['$."scan"'] },
      { format: 3, content_paths: [] },
      { format: 4, content_paths: [] },
    ]);
  });

  // Welche Stellen Verweise sind, steht nur am Format. Zeigt es an den Triggern vorbei auf eine andere Stelle, sucht die
  // Prüfung dort keinen Inhalt mehr: Ein gelöschter Inhalt fiele nicht auf, das Dokument ließe sich nicht mehr aufbauen.
  it("Angriff: meldet ein Format, dessen Stellen mit Verweisen an den Triggern vorbei geändert wurden; ein gelöschter Inhalt fiele sonst nicht mehr auf", async () => {
    await sql.unsafe(`
      CREATE TABLE gutachten (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), datei bytea, locked_at timestamptz);
      SELECT kern_seal_table('gutachten', 'locked_at');
    `);
    const original = Buffer.from("Gutachten, 12 Seiten");
    await db.festgeschrieben("gutachten", `'\\x${original.toString("hex")}'`);
    await db.vorbei(async (tx) => {
      await tx`update seal_formats set content_paths = ARRAY['$.anderswo']::jsonpath[] where table_name = 'gutachten'`;
      await tx`delete from seal_contents where content = ${original}`;
    });
    expect(await db.befundeZu("gutachten")).toEqual([
      { art: "siegel", tabelle: "gutachten", zeile: null, befund: "Format weicht vom Eintrag im Audit-Log ab" },
    ]);
  });

  it("Angriff: Ein Inhalt liegt nie unter einem fremden SHA-256; ein an den Triggern vorbei getauschter fehlt dem Dokument", async () => {
    await sql.unsafe(`
      CREATE TABLE vertraege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), datei bytea, locked_at timestamptz);
      SELECT kern_seal_table('vertraege', 'locked_at');
    `);
    const original = Buffer.from("Vertrag, unterschrieben");
    const sha = createHash("sha256").update(original).digest("hex");
    const id = await db.festgeschrieben("vertraege", `'\\x${original.toString("hex")}'`);
    await expect(sql`insert into seal_contents (sha256, content) values (${"0".repeat(64)}, ${original})`).rejects.toThrow(
      /cannot insert a non-DEFAULT value into column "sha256"/,
    );
    await expect(db.vorbei((tx) => tx`update seal_contents set sha256 = ${"0".repeat(64)} where sha256 = ${sha}`)).rejects.toThrow(
      /column "sha256" can only be updated to DEFAULT/,
    );
    await db.vorbei((tx) => tx`update seal_contents set content = ${Buffer.from("Vertrag, gefälscht")} where sha256 = ${sha}`);
    expect(await sql`select count(*)::int as unter_altem_hash from seal_contents where sha256 = ${sha}`).toEqual([{ unter_altem_hash: 0 }]);
    expect(await db.befundeZu("vertraege")).toEqual([{ art: "siegel", tabelle: "vertraege", zeile: id, befund: "Inhalt zum Dokument fehlt" }]);
  });
});
