/*
 * Umstellung eines Projekts, das die Vorlage bis 0.3 übernommen hat (Siegel über die Zeile, Tabellen- und Spaltennamen
 * im Hash), auf Dokumente mit Formatversion (siegel.ts). Als eine neue Migration des Projekts, in einer Transaktion.
 *
 * Kein Siegel wird neu ausgestellt. Je altem Siegel legt die Umstellung den Text ab, über den sein Hash ging, als
 * Format 0; Binärdaten (bytea) daraus liegen einmal unter ihrem SHA-256 in seal_contents, im Text steht der SHA-256. Die
 * Prüfung rechnet ein altes Siegel danach aus diesem Text nach, und der Abgleich vergleicht die Tabellen mit ihm, über
 * eine Dokumentfunktion je Art, die das alte Schema auf das heutige abbildet. War ein Siegel schon gebrochen, ist sein
 * Text der Stand bei der Umstellung; er passt nicht zum Siegel, und der Befund bleibt derselbe. Neue Siegel bekommen
 * Format 1. Die Umstellung läuft nur durch, wenn die Prüfung danach keinen Befund meldet, den es vorher nicht gab.
 *
 * Quelle: GoBD, BMF-Schreiben vom 28.11.2019, Rz. 142 Nr. 1: Bei einer Migration darf nur das Format der Daten umgesetzt
 * werden, die Änderungen sind zu dokumentieren; dafür steht der Hinweis in der Kette.
 *
 * Nicht überführen lässt sich ein Befund zur Anmeldung in sealed_tables (die Tabelle liest danach niemand mehr): Die
 * Umstellung bricht dann ab, der Befund ist vorher zu klären.
 */

import { migrationsSperre } from "./migration.ts";
import { pruefung } from "./pruefung.ts";
import { dokumentTabellen, siegelFunktionen } from "./siegel.ts";
import { ANWEISUNGSGRENZE, pruefePraefix, type VorlageOptionen } from "./vorlage.ts";

/** Die Umstellung als Anweisungen, getrennt mit ANWEISUNGSGRENZE; der Akteur der Transaktion steht im Hinweis in der Kette */
export function umstellungSql({ praefix: p }: VorlageOptionen): string {
  pruefePraefix(p);
  return [
    ...nurInTransaktion(p),
    ...migrationsSperre(p),
    `SELECT ${p}_migration_begin()`,
    // seals behält columns für die alten Siegel; neue tragen stattdessen ihr Format
    "ALTER TABLE seals ALTER COLUMN columns DROP NOT NULL",
    "ALTER TABLE seals ADD COLUMN format integer NOT NULL DEFAULT 0",
    "ALTER TABLE seals ALTER COLUMN format DROP DEFAULT",
    ...dokumentTabellen(p),
    `DROP FUNCTION ${p}_seal_table(regclass, text)`,
    `DROP FUNCTION ${p}_seal_digest(text, uuid, jsonb)`,
    `DROP FUNCTION ${p}_columns(regclass)`,
    ...[...siegelFunktionen(p), pruefung(p)].map((anweisung) => anweisung.replace(/^CREATE FUNCTION/, "CREATE OR REPLACE FUNCTION")),
    ueberfuehren(p),
    `SELECT ${p}_migration_check()`,
  ].join(`\n${ANWEISUNGSGRENZE}\n`);
}

/*
 * Die Umstellung öffnet selbst keine Transaktion. Liefen ihre Anweisungen einzeln, verschwände die Tabelle der Sperre
 * für Migrationen nach dem Aufruf wieder, und die Datenbank bliebe halb umgestellt. Dieselbe Probe vorab: Die Tabelle
 * aus der ersten Anweisung überlebt bis zur zweiten nur in einer Transaktion.
 */
function nurInTransaktion(p: string): string[] {
  return [
    `CREATE TEMP TABLE ${p}_umstellung () ON COMMIT DROP`,
    `DO $$
BEGIN
  IF to_regclass('pg_temp.${p}_umstellung') IS NULL THEN
    RAISE EXCEPTION 'Die Umstellung braucht eine Transaktion um alle ihre Anweisungen' USING ERRCODE = 'no_active_sql_transaction';
  END IF;
END;
$$`,
  ];
}

/** Befunde der alten Prüfung zur Anmeldung in sealed_tables; mit ihnen bricht die Umstellung ab */
const BEFUNDE_ZUR_ANMELDUNG = ["Angemeldete Tabelle fehlt in sealed_tables", "Anmeldung fehlt im Audit-Log", "Anmeldung weicht vom Eintrag im Audit-Log ab"];

/*
 * Je angemeldeter Tabelle: Trigger in der neuen Form (die Tabelle findet sich am alten Siegel-Trigger, unabhängig vom
 * Suchpfad), Format 0 mit seinen Dokumenten, Format 1 für neue Siegel. Der Text eines alten Siegels entsteht wie sein
 * Hash damals: die Zeile unter dem Namen der Tabelle, beschränkt auf die Spalten des Siegels; '{}', wenn die Zeile fehlt.
 * sealed_tables bleibt liegen und wird nicht mehr gelesen.
 */
function ueberfuehren(p: string): string {
  return `DO $$
DECLARE
  st sealed_tables;
  rel regclass;
  fn text;
  feld text;
  n bigint;
  anzahl bigint := 0;
BEGIN
  SELECT b.tabelle INTO fn FROM pg_temp.${p}_migration_befunde b
   WHERE b.befund IN (${BEFUNDE_ZUR_ANMELDUNG.map((befund) => `'${befund}'`).join(", ")}) ORDER BY b.tabelle LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Die Anmeldung der versiegelten Tabelle % passt nicht zum Audit-Log; das ist vor der Umstellung zu klären', fn
      USING ERRCODE = 'check_violation';
  END IF;
  FOR st IN SELECT * FROM sealed_tables ORDER BY table_name LOOP
    SELECT g.tgrelid::regclass INTO rel FROM pg_trigger g
     WHERE g.tgfoid = to_regproc('${p}_seal') AND NOT g.tgisinternal AND g.tgname = (st.table_name || '_seal')::name;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Zur versiegelten Tabelle % fehlt der Siegel-Trigger', st.table_name USING ERRCODE = 'check_violation';
    END IF;
    PERFORM ${p}_seal_triggers(rel, st.table_name, st.locked_column);
    fn := ${p}_seal_builder_name(st.table_name, 0);
    EXECUTE ${p}_seal_builder_sql(fn, rel, st.table_name);
    INSERT INTO seal_formats (table_name, format, builder, content_paths) VALUES (st.table_name, 0, fn, ${p}_seal_paths(rel, st.table_name));
    FOR feld IN SELECT a.attname FROM pg_attribute a
                 WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'bytea'::regtype LOOP
      EXECUTE format($q$
        INSERT INTO seal_contents (content)
        SELECT t.%1$I FROM %2$s t JOIN seals s ON s.row_id = t.id AND s.table_name = %3$L
         WHERE t.%1$I IS NOT NULL AND s.columns -> %3$L ? %4$L
        ON CONFLICT DO NOTHING
      $q$, feld, rel, st.table_name, feld);
    END LOOP;
    INSERT INTO seal_documents (seal_id, body)
    SELECT s.id, CASE WHEN b.doc IS NULL THEN '{}'
                      ELSE jsonb_build_object(st.table_name, ${p}_pick(b.doc -> st.table_name, s.columns -> st.table_name))::text END
      FROM seals s
     CROSS JOIN LATERAL (SELECT ${p}_seal_build(fn, s.row_id) AS doc) b
     WHERE s.table_name = st.table_name;
    GET DIAGNOSTICS n = ROW_COUNT;
    anzahl := anzahl + n;
    PERFORM ${p}_seal_format(st.table_name);
  END LOOP;
  INSERT INTO audit_log (actor, table_name, row_id, action, old_value, new_value)
  VALUES (nullif(current_setting('${p}.actor', true), ''), 'seal_documents', NULL, 'INSERT', NULL,
    jsonb_build_object('anzahl', anzahl, 'hinweis', format('Siegel vom Schema gelöst: Zu %s Siegeln aus der Zeit davor liegt jetzt der Text, über den ihr Hash ging, als Format 0. Kein Siegel wurde neu ausgestellt. Passt ein Text nicht zu seinem Siegel, war das Siegel schon vorher gebrochen; der Text ist dann der Stand bei der Umstellung.', anzahl)));
END;
$$`;
}
