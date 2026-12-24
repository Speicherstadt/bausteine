/*
 * Sperre für Migrationen an versiegelten Tabellen: <präfix>_migration_begin() merkt sich die Befunde der Prüfung,
 * <präfix>_migration_check() am Ende bricht ab, wenn einer dazugekommen ist. Ein Befund, den es vorher schon gab (etwa
 * ein erklärter), hält die Migration nicht auf. Beide Aufrufe stehen in derselben Transaktion wie die Migration.
 *
 * In beide Richtungen: Verschwindet ein Befund, bricht sie ebenso ab. Sonst verdeckte eine Migration eine Manipulation,
 * etwa indem sie den Wert zurücksetzt oder eine Funktion der Prüfung neu anlegt. Beseitigt sie einen Befund bewusst,
 * sagt sie das mit <präfix>_migration_check(befunde_beseitigen => true); Vorbild ist Haben (drizzle/0480 dort).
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
  -- Wie in ${p}_migration_check(): Einträge aus früheren Migrationen derselben Transaktion stünden sonst als Befund am
  -- Kopf in der Liste davor und gälten danach als verschwunden
  SET CONSTRAINTS ${s}.audit_log_chain_head IMMEDIATE;
  SET CONSTRAINTS ${s}.audit_log_chain_head DEFERRED;
  DROP TABLE IF EXISTS pg_temp.${p}_migration_befunde;
  CREATE TEMP TABLE ${p}_migration_befunde ON COMMIT DROP AS SELECT * FROM ${s}.${p}_integrity_problems(NULL);
END;
$$`,
    `CREATE FUNCTION ${s}.${p}_migration_check(befunde_beseitigen boolean DEFAULT false) RETURNS void
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  b record;
BEGIN
  IF to_regclass('pg_temp.${p}_migration_befunde') IS NULL THEN
    RAISE EXCEPTION '${p}_migration_check() ohne ${p}_migration_begin() in derselben Transaktion' USING ERRCODE = 'check_violation';
  END IF;
  -- Den Kopf der Kette schreibt ein Trigger erst beim Commit fort. Hier vorziehen, sonst gälte jeder Eintrag, den die
  -- Migration ins Audit-Log schreibt (etwa ein neues Format), als Befund am Kopf; danach wieder wie zuvor.
  SET CONSTRAINTS ${s}.audit_log_chain_head IMMEDIATE;
  SET CONSTRAINTS ${s}.audit_log_chain_head DEFERRED;
  DROP TABLE IF EXISTS pg_temp.${p}_migration_danach;
  CREATE TEMP TABLE ${p}_migration_danach ON COMMIT DROP AS SELECT * FROM ${s}.${p}_integrity_problems(NULL);
  SELECT count(*) OVER () AS anzahl, n.* INTO b
    FROM (SELECT * FROM pg_temp.${p}_migration_danach EXCEPT SELECT * FROM pg_temp.${p}_migration_befunde) n
   ORDER BY n.art, n.tabelle, n.zeile
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Die Migration erzeugt % neue Befunde, zuerst: % % %: %', b.anzahl, b.art, b.tabelle, coalesce(b.zeile, ''), b.befund
      USING ERRCODE = 'check_violation';
  END IF;
  IF NOT befunde_beseitigen THEN
    SELECT count(*) OVER () AS anzahl, n.* INTO b
      FROM (SELECT * FROM pg_temp.${p}_migration_befunde EXCEPT SELECT * FROM pg_temp.${p}_migration_danach) n
     ORDER BY n.art, n.tabelle, n.zeile
     LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Die Migration lässt % Befunde verschwinden, zuerst: % % %: %', b.anzahl, b.art, b.tabelle, coalesce(b.zeile, ''), b.befund
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  DROP TABLE pg_temp.${p}_migration_danach;
  DROP TABLE pg_temp.${p}_migration_befunde;
END;
$$`,
  ];
}
