import { randomBytes } from "node:crypto";
import postgres from "postgres";
import { ANWEISUNGSGRENZE, akteurEinstellung } from "../sql/vorlage.ts";

/*
 * Eigene, frische Datenbank neben TEST_DATABASE_URL für die SQL-Tests. Der Benutzer braucht CREATEDB und, um
 * Manipulationen nachzustellen (session_replication_role), Superuser-Rechte.
 */
export const testUrl = process.env.TEST_DATABASE_URL;

export interface Befund {
  art: string;
  tabelle: string;
  zeile: string | null;
  befund: string;
}

export interface Dokument {
  table_name: string;
  format: number;
  digest: string;
  body: string;
}

export interface TestDatenbank {
  sql: postgres.Sql;
  /** Führt Anweisungen aus, getrennt mit ANWEISUNGSGRENZE, in einer Transaktion wie eine Migration */
  migrieren(anweisungen: string): Promise<void>;
  /** Schreibt wie eine App: Transaktion mit Akteur */
  mitAkteur<T>(akteur: string, arbeit: (tx: postgres.TransactionSql) => Promise<T>): Promise<T>;
  /** Schreibt an den Triggern vorbei, wie jemand mit Rechten an der Datenbank */
  vorbei(arbeit: (tx: postgres.TransactionSql) => Promise<unknown>): Promise<void>;
  befunde(): Promise<Befund[]>;
  befundeZu(art: string): Promise<Befund[]>;
  /** Siegel und Dokument einer Zeile */
  dokument(id: string): Promise<Dokument>;
  /** Legt eine Zeile an (werte: alle Spalten nach id, in ihrer Reihenfolge) und schreibt sie in einer zweiten Transaktion über locked_at fest */
  festgeschrieben(tabelle: string, werte: string, wann?: string): Promise<string>;
  /**
   * Eine Rolle wie die App bei getrennten Rollen: liest jede Tabelle, die es schon gibt, schreibt nur die genannten. TEMP
   * hat sie wie jede Rolle, solange es niemand entzieht. Wird mit der Datenbank gelöscht.
   */
  appRolle(schreibt: string[]): Promise<string>;
  /** Wie mitAkteur, nur als die Rolle */
  alsRolle<T>(rolle: string, arbeit: (tx: postgres.TransactionSql) => Promise<T>): Promise<T>;
  schliessen(): Promise<void>;
}

export async function testDatenbank(praefix: string): Promise<TestDatenbank> {
  const name = `gobd_kern_${randomBytes(4).toString("hex")}`;
  const admin = postgres(testUrl!, { max: 1, onnotice: () => {} });
  await admin.unsafe(`CREATE DATABASE ${name}`);
  const ziel = new URL(testUrl!);
  ziel.pathname = `/${name}`;
  const sql = postgres(ziel.toString(), { max: 4, onnotice: () => {} });
  const mitAkteur: TestDatenbank["mitAkteur"] = (akteur, arbeit) =>
    sql.begin(async (tx) => {
      await tx`select set_config(${akteurEinstellung(praefix)}, ${akteur}, true)`;
      return arbeit(tx);
    }) as never;
  const befunde = () => sql.unsafe<Befund[]>(`select art, tabelle, zeile, befund from ${praefix}_integrity_problems(100)`);
  // Rollen gelten für den ganzen Server; sie fallen erst nach der Datenbank, in der ihre Rechte stehen
  const rollen: string[] = [];
  return {
    sql,
    migrieren: async (anweisungen) => {
      await sql.begin(async (tx) => {
        for (const anweisung of anweisungen.split(ANWEISUNGSGRENZE)) await tx.unsafe(anweisung);
      });
    },
    mitAkteur,
    vorbei: async (arbeit) => {
      await sql.begin(async (tx) => {
        await tx`set local session_replication_role = replica`;
        await arbeit(tx);
      });
    },
    befunde,
    befundeZu: async (art) => (await befunde()).filter((b) => b.tabelle === art),
    dokument: async (id) => {
      const [zeile] = await sql<Dokument[]>`
        select s.table_name, s.format, s.digest, d.body from seals s join seal_documents d on d.seal_id = s.id where s.row_id = ${id}`;
      return zeile!;
    },
    festgeschrieben: async (tabelle, werte, wann = "2026-03-02 10:00:00+00") => {
      const [zeile] = await mitAkteur("anna", (tx) => tx.unsafe(`insert into ${tabelle} values (default, ${werte}) returning id`));
      await mitAkteur("anna", (tx) => tx.unsafe(`update ${tabelle} set locked_at = '${wann}' where id = '${zeile!.id}'`));
      return zeile!.id as string;
    },
    appRolle: async (schreibt) => {
      const rolle = `gobd_app_${randomBytes(4).toString("hex")}`;
      rollen.push(rolle);
      await sql.unsafe(`CREATE ROLE ${rolle} NOLOGIN`);
      await sql.unsafe(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${rolle}`);
      for (const tabelle of schreibt) await sql.unsafe(`GRANT INSERT, UPDATE, DELETE ON ${tabelle} TO ${rolle}`);
      return rolle;
    },
    alsRolle: (rolle, arbeit) =>
      mitAkteur("anna", async (tx) => {
        await tx.unsafe(`SET LOCAL ROLE ${rolle}`);
        return arbeit(tx);
      }),
    schliessen: async () => {
      await sql.end();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      for (const rolle of rollen) await admin.unsafe(`DROP ROLE IF EXISTS ${rolle}`);
      await admin.end();
    },
  };
}
