import { createHash } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { vorlageSql } from "./vorlage.ts";

/*
 * Binärdaten stehen nicht im Dokument, sondern einmal unter ihrem SHA-256 in seal_contents (siegel.ts); gegen eine eigene
 * Datenbank, ohne TEST_DATABASE_URL übersprungen.
 */
describe.skipIf(!testUrl)("Inhalte unter ihrem SHA-256", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;

  const datei = Buffer.from("%PDF-1.7 Rechnung 4711 \u0000ÿ");
  const hex = datei.toString("hex");
  const verweis = { seal_content: createHash("sha256").update(datei).digest("hex") };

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
    expect(await sql`select sha256, content from seal_contents`).toEqual([{ sha256: verweis.seal_content, content: datei }]);

    const [aufgebaut] = await sql`
      select jsonb_populate_record(null::scans, d.body::jsonb - 'datei') = (select t from (select id, name, null::bytea as datei, locked_at from scans) t where t.id = s.row_id) as zeile,
             (select c.content from seal_contents c where c.sha256 = d.body::jsonb -> 'datei' ->> 'seal_content') = (select t.datei from scans t where t.id = s.row_id) as inhalt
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
                 SELECT jsonb_agg(jsonb_build_object('id', a.id, 'mail_id', a.mail_id, 'datei', jsonb_build_object('seal_content', encode(sha256(a.datei), 'hex'))) ORDER BY a.id)
                   FROM anhaenge a WHERE a.mail_id = m.id), '[]'::jsonb))
          FROM mails m WHERE m.id = rid;
      END;
      SELECT kern_seal_table('mails', 'locked_at', 'kern_doc_mail');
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
    expect(JSON.parse((await db.dokument(mail!.id)).body).anhaenge).toEqual([expect.objectContaining({ datei: { seal_content: erwartet } })]);
    expect(await db.befundeZu("mails")).toEqual([]);
  });
});
