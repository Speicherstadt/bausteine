/*
 * Sperre für Migrationen an versiegelten Tabellen: <präfix>_migration_begin() merkt sich die Befunde der Prüfung,
 * <präfix>_migration_check() am Ende bricht ab, wenn einer dazugekommen ist. Ein Befund, den es vorher schon gab (etwa
 * ein erklärter), hält die Migration nicht auf. Beide Aufrufe stehen in derselben Transaktion wie die Migration.
 *
 * Quelle: GoBD, BMF-Schreiben vom 28.11.2019, Rz. 142 Nr. 1: Eine Migration darf nur das Format der Daten umsetzen,
 * nicht ihren Inhalt ändern.
 */

import { SUCHPFAD } from "./vorlage.ts";

export function migrationsSperre(p: string, s: string): string[] {
  return [
    `CREATE FUNCTION ${s}.${p}_migration_begin() RETURNS void
LANGUAGE plpgsql ${SUCHPFAD} AS $$
BEGIN
  DROP TABLE IF EXISTS pg_temp.${p}_migration_befunde;
  CREATE TEMP TABLE ${p}_migration_befunde ON COMMIT DROP AS SELECT * FROM ${s}.${p}_integrity_problems(NULL);
END;
$$`,
    `CREATE FUNCTION ${s}.${p}_migration_check() RETURNS void
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  neu record;
BEGIN
  IF to_regclass('pg_temp.${p}_migration_befunde') IS NULL THEN
    RAISE EXCEPTION '${p}_migration_check() ohne ${p}_migration_begin() in derselben Transaktion' USING ERRCODE = 'check_violation';
  END IF;
  -- Den Kopf der Kette schreibt ein Trigger erst beim Commit fort. Hier vorziehen, sonst gälte jeder Eintrag, den die
  -- Migration ins Audit-Log schreibt (etwa ein neues Format), als Befund am Kopf; danach wieder wie zuvor.
  SET CONSTRAINTS ${s}.audit_log_chain_head IMMEDIATE;
  SET CONSTRAINTS ${s}.audit_log_chain_head DEFERRED;
  SELECT count(*) OVER () AS anzahl, n.* INTO neu
    FROM (SELECT * FROM ${s}.${p}_integrity_problems(NULL) EXCEPT SELECT * FROM pg_temp.${p}_migration_befunde) n
   ORDER BY n.art, n.tabelle, n.zeile
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Die Migration erzeugt % neue Befunde, zuerst: % % %: %', neu.anzahl, neu.art, neu.tabelle, coalesce(neu.zeile, ''), neu.befund
      USING ERRCODE = 'check_violation';
  END IF;
  DROP TABLE pg_temp.${p}_migration_befunde;
END;
$$`,
  ];
}
