import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type TestDatenbank, testDatenbank, testUrl } from "../testing/datenbank.ts";
import { umstellungSql } from "./umstellung.ts";
import { akteurEinstellung, vorlageSql } from "./vorlage.ts";

/* Die Vorlage gegen eine eigene, frische Datenbank (testing/datenbank.ts); ohne TEST_DATABASE_URL übersprungen */
describe.skipIf(!testUrl)("SQL-Vorlage gegen Postgres", () => {
  let db: TestDatenbank;
  let sql: postgres.Sql;
  let mitAkteur: TestDatenbank["mitAkteur"];
  let befunde: () => Promise<Omit<Awaited<ReturnType<TestDatenbank["befunde"]>>[number], "zeile">[]>;

  beforeAll(async () => {
    db = await testDatenbank("kern");
    ({ sql, mitAkteur } = db);
    befunde = () => sql`select art, tabelle, befund from kern_integrity_problems(100)`;
    await db.migrieren(vorlageSql({ praefix: "kern" }));
    await sql.unsafe(`
      CREATE TABLE notizen (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text NOT NULL, geheim text);
      CREATE TABLE belege (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), betrag_cent bigint NOT NULL, locked_at timestamptz);
      CREATE TABLE eingaenge (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), sha256 text NOT NULL);
      SELECT kern_audit_table('notizen', 'geheim');
      SELECT kern_seal_table('belege', 'locked_at');
      SELECT kern_seal_table('eingaenge');
    `);
  });

  afterAll(() => db?.schliessen());

  it("hat nach dem Einrichten eine gültige Kette ohne Befund", async () => {
    expect(await befunde()).toEqual([]);
    const [kopf] = await sql`select seq from audit_chain`;
    expect(Number(kopf!.seq)).toBeGreaterThan(0); // die Anmeldung der versiegelten Tabellen steht schon im Log
  });

  it("schreibt jede Änderung mit Akteur ins Audit-Log, ohne ausgelassene Spalten, und verkettet sie", async () => {
    const [n] = await mitAkteur("anna", (tx) => tx`insert into notizen (text, geheim) values ('Hallo', 'pst') returning id`);
    await mitAkteur("ben", (tx) => tx`update notizen set text = 'Hallo Welt' where id = ${n!.id}`);
    const eintraege = await sql`select actor, action, new_value, seq, prev_hash, row_hash from audit_log where table_name = 'notizen' order by seq`;
    expect(eintraege.map((e) => [e.actor, e.action])).toEqual([
      ["anna", "INSERT"],
      ["ben", "UPDATE"],
    ]);
    expect(eintraege[0]!.new_value).not.toHaveProperty("geheim");
    const [kopf] = await sql`select seq, hash from audit_chain`;
    const [letzter] = await sql`select seq, row_hash from audit_log order by seq desc limit 1`;
    expect(kopf!.seq).toBe(letzter!.seq);
    expect(Buffer.from(kopf!.hash).equals(Buffer.from(letzter!.row_hash))).toBe(true);
    expect(await befunde()).toEqual([]);
  });

  it("setzt die Zeitpunkte von Eintrag und Siegel selbst beim Schreiben, nicht aus den Standardwerten", async () => {
    const zurueck = new Error("zurückrollen");
    await sql
      .begin(async (tx) => {
        await tx`alter table audit_log alter column at set default '2020-01-01 00:00:00+00'`;
        await tx`alter table seals alter column created_at set default '2020-01-01 00:00:00+00'`;
        await tx`select set_config(${akteurEinstellung("kern")}, 'anna', true)`;
        const [beleg] = await tx`insert into eingaenge (sha256) values ('ab') returning id`;
        expect(await tx`select at > now() and at <= clock_timestamp() as jetzt from audit_log order by seq desc limit 1`).toEqual([{ jetzt: true }]);
        expect(await tx`select created_at > now() and created_at <= clock_timestamp() as jetzt from seals where row_id = ${beleg!.id}`).toEqual([
          { jetzt: true },
        ]);
        throw zurueck;
      })
      .catch((error: unknown) => {
        if (error !== zurueck) throw error;
      });
  });

  it("lehnt Ändern, Löschen und Leeren von Audit-Log, Kopf, Siegeln, Dokumenten, Formaten und Inhalten ab", async () => {
    await expect(sql`update audit_log set actor = 'x'`).rejects.toThrow(/darf nur ergänzt werden/);
    await expect(sql`delete from audit_log`).rejects.toThrow(/darf nur ergänzt werden/);
    await expect(sql`truncate audit_log`).rejects.toThrow(/darf nur ergänzt werden/);
    await expect(sql`update audit_chain set seq = 1`).rejects.toThrow(/nur vom Audit-Log fortgeschrieben/);
    // Zeilen-Trigger feuern nur, wo es Zeilen gibt: ein Siegel samt Dokument und ein Inhalt
    await mitAkteur("anna", (tx) => tx`insert into eingaenge (sha256) values ('ef')`);
    await sql`insert into seal_contents (content) values ('\\x2550')`;
    await expect(sql`update seals set digest = 'x'`).rejects.toThrow(/darf nur ergänzt werden/);
    await expect(sql`truncate seals cascade`).rejects.toThrow(/seals darf nur ergänzt werden/);
    for (const [tabelle, spalte] of [
      ["seal_documents", "body"],
      ["seal_formats", "builder"],
      ["seal_contents", "content"],
    ]) {
      await expect(sql.unsafe(`update ${tabelle} set ${spalte} = null`)).rejects.toThrow(/darf nur ergänzt werden/);
      await expect(sql.unsafe(`delete from ${tabelle}`)).rejects.toThrow(/darf nur ergänzt werden/);
      await expect(sql.unsafe(`truncate ${tabelle}`)).rejects.toThrow(/darf nicht geleert werden/);
    }
    await expect(sql`truncate notizen`).rejects.toThrow(/darf nicht geleert werden/);
  });

  it("lässt einen Entwurf ändern und löschen, versiegelt ihn beim Festschreiben und sperrt ihn danach", async () => {
    const [entwurf] = await mitAkteur("anna", (tx) => tx`insert into belege (betrag_cent) values (11900) returning id`);
    await mitAkteur("anna", (tx) => tx`update belege set betrag_cent = 11950 where id = ${entwurf!.id}`);
    expect(await sql`select 1 from seals where row_id = ${entwurf!.id}`).toHaveLength(0);
    await mitAkteur("anna", (tx) => tx`update belege set locked_at = now() where id = ${entwurf!.id}`);
    expect(await sql`select 1 from seals where row_id = ${entwurf!.id}`).toHaveLength(1);
    await expect(sql`update belege set betrag_cent = 1 where id = ${entwurf!.id}`).rejects.toThrow(/ist festgeschrieben/);
    await expect(sql`delete from belege where id = ${entwurf!.id}`).rejects.toThrow(/ist festgeschrieben/);
    await expect(sql`truncate belege`).rejects.toThrow(/darf nicht geleert werden/);

    const [anderer] = await mitAkteur("anna", (tx) => tx`insert into belege (betrag_cent) values (500) returning id`);
    await mitAkteur("anna", (tx) => tx`delete from belege where id = ${anderer!.id}`);
    expect(await befunde()).toEqual([]);
  });

  it("versiegelt Zeilen ohne Spalte zum Festschreiben ab dem Einfügen", async () => {
    const [e] = await mitAkteur("system:mail", (tx) => tx`insert into eingaenge (sha256) values (${"ab".repeat(32)}) returning id`);
    expect(await sql`select 1 from seals where row_id = ${e!.id}`).toHaveLength(1);
    await expect(sql`update eingaenge set sha256 = 'x' where id = ${e!.id}`).rejects.toThrow(/darf nur ergänzt werden/);
    await expect(sql`delete from eingaenge where id = ${e!.id}`).rejects.toThrow(/darf nur ergänzt werden/);
  });

  it("lehnt Änderungen mit Audit-Eintrag außerhalb von READ COMMITTED ab", async () => {
    await expect(sql.begin("isolation level repeatable read", (tx) => tx`insert into notizen (text) values ('x')`)).rejects.toThrow(/nur unter READ COMMITTED/);
  });

  it("lehnt es ab, eine Tabelle ein zweites Mal als Art anzumelden", async () => {
    await expect(sql`select kern_seal_table('belege', 'locked_at')`).rejects.toThrow(/Die Art belege ist schon angemeldet/);
    expect(await befunde()).toEqual([]);
  });

  it("quotiert Tabellen- und Spaltennamen in den Anmelde-Funktionen und der Prüfung", async () => {
    await sql.unsafe(`
      CREATE TABLE "we'ird""tab" (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "ge'heim" text, "lock'ed""at" timestamptz);
      SELECT kern_seal_table('"we''ird""tab"', 'lock''ed"at');
    `);
    await mitAkteur("anna", (tx) => tx.unsafe(`insert into "we'ird""tab" ("ge'heim", "lock'ed""at") values ('x', now())`));
    await expect(sql.unsafe(`update "we'ird""tab" set "ge'heim" = 'y'`)).rejects.toThrow(/ist festgeschrieben/);
    expect(await sql`select 1 from seals where table_name = ${"we'ird\"tab"}`).toHaveLength(1);
    expect(await befunde()).toEqual([]);
  });

  it("meldet eine an den Triggern vorbei geänderte versiegelte Zeile im Abgleich und einen veränderten Eintrag im Audit-Log", async () => {
    const [b] = await mitAkteur("anna", (tx) => tx`insert into belege (betrag_cent, locked_at) values (2000, now()) returning id`);
    expect(await befunde()).toEqual([]);
    await db.vorbei(async (tx) => {
      await tx`update belege set betrag_cent = 1 where id = ${b!.id}`;
      await tx`update audit_log set actor = 'mallory' where seq = 1`;
    });
    const gefunden = await befunde();
    expect(gefunden).toContainEqual({ art: "abgleich", tabelle: "belege", befund: "Tabellen weichen vom Dokument ab" });
    expect(gefunden).not.toContainEqual(expect.objectContaining({ art: "siegel", tabelle: "belege" }));
    expect(gefunden).toContainEqual({ art: "kette", tabelle: "audit_log", befund: "Inhalt passt nicht zum Hash" });
  });

  it("meldet ein Siegel, das im Audit-Log steht, aber samt Zeile an den Triggern vorbei gelöscht wurde", async () => {
    const [e] = await mitAkteur("anna", (tx) => tx`insert into eingaenge (sha256) values (${"cd".repeat(32)}) returning id`);
    const [s] = await sql`select id from seals where row_id = ${e!.id}`;
    const [eintrag] = await sql`select seq from audit_log where table_name = 'seals' and row_id = ${s!.id} and action = 'INSERT'`;
    await db.vorbei(async (tx) => {
      await tx`delete from seal_documents where seal_id = ${s!.id}`;
      await tx`delete from seals where id = ${s!.id}`;
      await tx`delete from eingaenge where id = ${e!.id}`;
    });
    const gefunden = await sql`select art, tabelle, zeile, seq, befund from kern_integrity_problems(100) where tabelle = 'eingaenge'`;
    expect(gefunden).toEqual([{ art: "siegel", tabelle: "eingaenge", zeile: e!.id, seq: eintrag!.seq, befund: "Siegel fehlt, steht aber im Audit-Log" }]);
  });

  it("Angriff: meldet ein an den Triggern vorbei aus seal_formats genommenes Format", async () => {
    const [b] = await mitAkteur("anna", (tx) => tx`insert into belege (betrag_cent, locked_at) values (3000, now()) returning id`);
    await db.vorbei(async (tx) => {
      await tx`delete from seal_formats where table_name = 'belege'`;
      await tx`update belege set betrag_cent = 1 where id = ${b!.id}`;
    });
    const gefunden = await befunde();
    expect(gefunden).toContainEqual({ art: "siegel", tabelle: "belege", befund: "Angemeldetes Format fehlt in seal_formats" });
    expect(gefunden).toContainEqual({ art: "siegel", tabelle: "belege", befund: "Format des Siegels ist nicht angemeldet" });
  });
});

describe("vorlageSql", () => {
  it("lehnt ein Präfix ab, das kein einfacher Bezeichner ist", () => {
    expect(() => vorlageSql({ praefix: "x; drop table audit_log" })).toThrow(/Ungültiges Präfix/);
    expect(() => vorlageSql({ praefix: "Groß" })).toThrow(/Ungültiges Präfix/);
    expect(akteurEinstellung("belegt")).toBe("belegt.actor");
  });

  // Das Schema steht in jeder Funktion; mit pg_temp entstünden die Tabellen der Vorlage still als temporäre
  it("Angriff: lehnt ein Schema ab, das kein einfacher Bezeichner oder ein Schema des Systems ist", () => {
    for (const schema of ["x; DROP TABLE audit_log; --", "Buch", "buch.kern", "", "pg_temp", "pg_catalog"]) {
      expect(() => vorlageSql({ praefix: "kern", schema }), schema).toThrow(/Ungültiges Schema/);
      expect(() => umstellungSql({ praefix: "kern", schema }), schema).toThrow(/Ungültiges Schema/);
    }
  });

  it("nennt kein Produkt: Funktionen und Sperre tragen nur das Präfix", () => {
    const text = vorlageSql({ praefix: "abc" });
    expect(text).not.toMatch(/haben/i);
    expect(text).toContain("hashtext('abc.audit_chain')");
    expect(text).toContain("current_setting('abc.actor', true)");
  });
});
