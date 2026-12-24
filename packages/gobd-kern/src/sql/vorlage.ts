/*
 * SQL-Vorlage für Hash-Kette, Siegel und Sperren in Postgres, nach dem Vorbild von Haben (drizzle/0001, 0062, 0063,
 * 0201 dort). Ein neues Projekt übernimmt sie einmal in seine erste Migration; danach gehört das SQL dem Projekt, eine
 * Änderung wird eine neue Migration. Die Unveränderbarkeit hängt so an Triggern in der Datenbank, nicht am App-Code.
 *
 * Unterschiede zu Haben: Tabellen werden nicht im SQL aufgezählt, sondern mit <präfix>_audit_table und
 * <präfix>_seal_table angemeldet; versiegelt wird ein Dokument mit Formatversion statt der Zeile (siegel.ts); eine
 * leere Kette ist gültig. Gleich sind Kette, Kopf der Kette und Sperren.
 *
 * Jede Funktion läuft mit festem Suchpfad und nennt Tabellen und Funktionen mit Schema: Sonst überdeckte eine temporäre
 * Tabelle der schreibenden Sitzung (etwa audit_log) die echte, und die Trigger schrieben dorthin. Die Trigger, die ins
 * Audit-Log, in die Siegel und in den Kopf der Kette schreiben, laufen mit den Rechten des Eigentümers; die App braucht
 * dort nur SELECT. Ausführen darf sie nur der Eigentümer, sonst hängte jemand sie an eine eigene Tabelle.
 * https://www.postgresql.org/docs/16/sql-createfunction.html#SQL-CREATEFUNCTION-SECURITY
 */

import { migrationsSperre } from "./migration.ts";
import { pruefung } from "./pruefung.ts";
import { dokumentTabellen, siegelFunktionen } from "./siegel.ts";

export interface VorlageOptionen {
  /** Präfix für Funktionen, die Einstellung des Akteurs (<präfix>.actor) und die Sperre der Kette, etwa „belegt“ */
  praefix: string;
  /** Schema für Tabellen und Funktionen der Vorlage, ohne Angabe public */
  schema?: string;
}

/** Trennzeichen zwischen Anweisungen, wie drizzle-kit es in Migrationen erwartet */
export const ANWEISUNGSGRENZE = "--> statement-breakpoint";

/** Suchpfad jeder Funktion der Vorlage: nur eingebaute Namen, temporäre Tabellen zuletzt, alles andere mit Schema */
export const SUCHPFAD = "SET search_path = pg_catalog, pg_temp";

/**
 * Feste Textform von Zeitstempeln, Zeiträumen, Binärdaten, Intervallen, Gleitkommazahlen und Geldbeträgen, unabhängig von
 * der Sitzung, für Dokument und Audit-Log. Diese Einstellungen darf jede Rolle setzen; mit extra_float_digits = -15 hielte
 * to_jsonb 1234.5678 als 1000 fest, mit lc_monetary = 'ja_JP.UTF-8' 1234,57 als ￥123,457. C gibt es auf jedem Server.
 * https://www.postgresql.org/docs/16/runtime-config-client.html#RUNTIME-CONFIG-CLIENT-FORMAT
 * https://www.postgresql.org/docs/16/runtime-config-client.html#RUNTIME-CONFIG-CLIENT-STATEMENT
 */
export const TEXTFORM =
  "SET TimeZone = 'UTC' SET DateStyle = 'ISO, MDY' SET bytea_output = 'hex' SET IntervalStyle = 'postgres' SET extra_float_digits = 1 SET lc_monetary = 'C'";

/** Name der Einstellung, in der eine Transaktion ihren Akteur für das Audit-Log setzt (set_config(…, true)) */
export function akteurEinstellung(praefix: string): string {
  pruefePraefix(praefix);
  return `${praefix}.actor`;
}

export function pruefePraefix(praefix: string): void {
  if (!/^[a-z][a-z0-9_]{0,30}$/.test(praefix)) {
    throw new Error(`Ungültiges Präfix „${praefix}“: Kleinbuchstaben, Ziffern und _, höchstens 31 Zeichen`);
  }
}

/**
 * Präfix und Schema geprüft, das Schema in Anführungszeichen, damit auch ein Schlüsselwort wie user geht. pg_ ist dem
 * System vorbehalten; mit pg_temp entstünden die Tabellen still als temporäre.
 * https://www.postgresql.org/docs/16/sql-createschema.html
 */
export function namen({ praefix, schema = "public" }: VorlageOptionen): { p: string; s: string } {
  pruefePraefix(praefix);
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema.startsWith("pg_")) {
    throw new Error(`Ungültiges Schema „${schema}“: Kleinbuchstaben, Ziffern und _, höchstens 63 Zeichen, nicht mit pg_ am Anfang`);
  }
  return { p: praefix, s: `"${schema}"` };
}

/** Die Vorlage für ein neues Projekt als Anweisungen, getrennt mit ANWEISUNGSGRENZE */
export function vorlageSql(optionen: VorlageOptionen): string {
  const { p, s } = namen(optionen);
  return [
    ...tabellen(s),
    ...sperrFunktionen(p, s),
    ...auditFunktionen(p, s),
    ...kopfFunktionen(p, s),
    ...kopf(p, s),
    ...siegel(p, s),
    ...pruefung(p, s),
    ...migrationsSperre(p, s),
    nurFuerEigentuemer(p, s),
  ].join(`\n${ANWEISUNGSGRENZE}\n`);
}

function tabellen(s: string): string[] {
  return [
    `CREATE TABLE ${s}.audit_log (
  id bigserial PRIMARY KEY,
  at timestamp with time zone NOT NULL DEFAULT now(),
  actor text,
  table_name text NOT NULL,
  row_id text,
  action text NOT NULL,
  old_value jsonb,
  new_value jsonb,
  seq bigint NOT NULL,
  prev_hash bytea NOT NULL,
  row_hash bytea NOT NULL
)`,
    `CREATE UNIQUE INDEX audit_log_seq ON ${s}.audit_log (seq)`,
    `CREATE TABLE ${s}.audit_chain (
  id smallint PRIMARY KEY DEFAULT 1,
  seq bigint NOT NULL,
  hash bytea NOT NULL,
  CONSTRAINT audit_chain_single_row CHECK (id = 1)
)`,
    // table_name ist die Art, format die Version ihres Dokuments; der Hash geht über den Text in seal_documents
    `CREATE TABLE ${s}.seals (
  id bigserial PRIMARY KEY,
  table_name text NOT NULL,
  row_id uuid NOT NULL,
  format integer NOT NULL,
  digest text NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now()
)`,
    `CREATE UNIQUE INDEX seals_row ON ${s}.seals (table_name, row_id)`,
  ];
}

/** Sperren für Audit-Log und Siegel; die Umstellung legt sie über eine ältere Vorlage neu an */
export function sperrFunktionen(p: string, s: string): string[] {
  return [
    `CREATE FUNCTION ${s}.${p}_append_only() RETURNS trigger
LANGUAGE plpgsql ${SUCHPFAD} AS $$
BEGIN
  RAISE EXCEPTION '% darf nur ergänzt werden', TG_TABLE_NAME USING ERRCODE = 'check_violation';
END;
$$`,
    // Zeilen-Trigger feuern bei TRUNCATE nicht; ohne diese Sperre leerte TRUNCATE (auch per CASCADE) geschützte Tabellen
    `CREATE FUNCTION ${s}.${p}_reject_truncate() RETURNS trigger
LANGUAGE plpgsql ${SUCHPFAD} AS $$
BEGIN
  RAISE EXCEPTION '% darf nicht geleert werden: TRUNCATE umgeht die Sperre der Zeilen und das Audit-Log', TG_TABLE_NAME
    USING ERRCODE = 'check_violation';
END;
$$`,
  ];
}

/**
 * Schreibt jede Änderung einer angemeldeten Tabelle ins Audit-Log, in der festen Textform. Spalten in den Argumenten des
 * Triggers (etwa ciphertext) kommen nicht ins Protokoll.
 */
function protokollieren(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
${TEXTFORM} ${SUCHPFAD}
AS $$
DECLARE
  old_json jsonb := CASE WHEN TG_OP <> 'INSERT' THEN to_jsonb(OLD) END;
  new_json jsonb := CASE WHEN TG_OP <> 'DELETE' THEN to_jsonb(NEW) END;
BEGIN
  IF TG_NARGS > 0 THEN
    old_json := old_json - TG_ARGV;
    new_json := new_json - TG_ARGV;
  END IF;
  INSERT INTO ${s}.audit_log (actor, table_name, row_id, action, old_value, new_value)
  VALUES (
    nullif(current_setting('${p}.actor', true), ''),
    TG_TABLE_NAME,
    coalesce(new_json ->> 'id', old_json ->> 'id'),
    TG_OP,
    old_json,
    new_json
  );
  RETURN NULL;
END;
$$`;
}

/** Funktionen von Audit-Log und Kette; die Umstellung legt sie über eine ältere Vorlage neu an */
export function auditFunktionen(p: string, s: string): string[] {
  return [
    protokollieren(p, s),
    // Hash eines Eintrags: SHA-256(Vorgänger || Inhalt); jsonb hat eine feste Textform, der Zeitpunkt steht in UTC
    `CREATE FUNCTION ${s}.${p}_audit_hash(prev bytea, r ${s}.audit_log) RETURNS bytea
LANGUAGE sql STABLE ${SUCHPFAD} AS $$
  SELECT sha256(prev || convert_to(jsonb_build_array(
    r.seq,
    to_char(r.at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    r.actor,
    r.table_name,
    r.row_id,
    r.action,
    r.old_value,
    r.new_value
  )::text, 'UTF8'))
$$`,
    `CREATE FUNCTION ${s}.${p}_audit_genesis() RETURNS bytea
LANGUAGE sql IMMUTABLE ${SUCHPFAD} AS $$ SELECT decode(repeat('00', 32), 'hex') $$`,
    // Jeder Eintrag hängt sich an den letzten. Die Sperre hält bis zum Ende der Transaktion; unter REPEATABLE READ
    // oder SERIALIZABLE wäre der Vorgänger womöglich nicht sichtbar und die Kette verzweigte sich, dort wird abgelehnt.
    `CREATE FUNCTION ${s}.${p}_audit_chain() RETURNS trigger
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  last ${s}.audit_log;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Änderungen mit Eintrag im Audit-Log nur unter READ COMMITTED, sonst verzweigt die Hash-Kette'
      USING ERRCODE = 'check_violation';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('${p}.audit_chain'));
  SELECT * INTO last FROM ${s}.audit_log ORDER BY seq DESC LIMIT 1;
  NEW.seq := coalesce(last.seq, 0) + 1;
  NEW.prev_hash := coalesce(last.row_hash, ${s}.${p}_audit_genesis());
  -- Zeitpunkt unter der Sperre und nicht aus dem Standardwert: now() ist der Beginn der Transaktion, eine früh geöffnete
  -- datierte damit vor ihren Vorgänger zurück, ein geänderter Standardwert ebenso. So steigt at mit seq, solange die Uhr
  -- des Servers nicht zurückspringt.
  -- https://www.postgresql.org/docs/16/functions-datetime.html#FUNCTIONS-DATETIME-CURRENT
  NEW.at := clock_timestamp();
  NEW.row_hash := ${s}.${p}_audit_hash(NEW.prev_hash, NEW);
  RETURN NEW;
END;
$$`,
    // Jede Änderung der Tabelle ins Audit-Log, TRUNCATE gesperrt; ausgelassene Spalten (etwa ciphertext) als Argumente
    `CREATE FUNCTION ${s}.${p}_audit_table(tbl regclass, VARIADIC skip text[] DEFAULT '{}') RETURNS void
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  name text := (SELECT relname FROM pg_class WHERE oid = tbl);
  args text := (SELECT string_agg(quote_literal(s), ', ') FROM unnest(skip) AS s);
BEGIN
  EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_audit(%s)',
    name || '_audit', tbl, coalesce(args, ''));
  EXECUTE format('CREATE TRIGGER %I BEFORE TRUNCATE ON %s FOR EACH STATEMENT EXECUTE FUNCTION ${s}.${p}_reject_truncate()',
    name || '_no_truncate', tbl);
END;
$$`,
  ];
}

/** Funktionen am Kopf der Kette; die Umstellung legt sie über eine ältere Vorlage neu an */
export function kopfFunktionen(p: string, s: string): string[] {
  return [
    // Den Kopf erst beim Commit fortschreiben, mit dem letzten Eintrag der Transaktion. Mit den Rechten des Eigentümers:
    // Bis PostgreSQL 17 feuert der aufgeschobene Trigger mit der Rolle, die beim COMMIT gilt, also als App; erst ab 18 mit
    // der, die beim Einreihen galt. https://www.postgresql.org/docs/18/release-18.html
    `CREATE FUNCTION ${s}.${p}_audit_chain_head() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER ${SUCHPFAD} AS $$
BEGIN
  IF NEW.seq = (SELECT max(seq) FROM ${s}.audit_log) THEN
    UPDATE ${s}.audit_chain SET seq = NEW.seq, hash = NEW.row_hash WHERE id = 1;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Der Kopf der Kette im Audit-Log fehlt' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NULL;
END;
$$`,
    // Den Kopf schreibt nur der Trigger des Audit-Logs fort (Trigger-Tiefe größer als 1)
    `CREATE FUNCTION ${s}.${p}_audit_chain_guard() RETURNS trigger
LANGUAGE plpgsql ${SUCHPFAD} AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND pg_trigger_depth() > 1 THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Der Kopf der Kette wird nur vom Audit-Log fortgeschrieben' USING ERRCODE = 'check_violation';
END;
$$`,
  ];
}

/** Die Trigger, die Audit-Log und Kopf der Kette schützen, und der Kopf einer leeren Kette */
function kopf(p: string, s: string): string[] {
  return [
    `CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON ${s}.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION ${s}.${p}_append_only()`,
    `CREATE TRIGGER audit_log_chain BEFORE INSERT ON ${s}.audit_log
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_audit_chain()`,
    `CREATE CONSTRAINT TRIGGER audit_log_chain_head AFTER INSERT ON ${s}.audit_log
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_audit_chain_head()`,
    // Der Kopf einer leeren Kette: Nummer 0 und der Vorgänger des ersten Eintrags
    `INSERT INTO ${s}.audit_chain (id, seq, hash) VALUES (1, 0, ${s}.${p}_audit_genesis())`,
    `CREATE TRIGGER audit_chain_guard BEFORE UPDATE OR DELETE ON ${s}.audit_chain
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_audit_chain_guard()`,
    `CREATE TRIGGER audit_chain_no_truncate BEFORE TRUNCATE ON ${s}.audit_chain
  FOR EACH STATEMENT EXECUTE FUNCTION ${s}.${p}_append_only()`,
  ];
}

function siegel(p: string, s: string): string[] {
  return [
    `CREATE TRIGGER seals_append_only BEFORE UPDATE OR DELETE ON ${s}.seals
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_append_only()`,
    `CREATE TRIGGER seals_no_truncate BEFORE TRUNCATE ON ${s}.seals
  FOR EACH STATEMENT EXECUTE FUNCTION ${s}.${p}_append_only()`,
    `CREATE TRIGGER seals_audit AFTER INSERT ON ${s}.seals
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_audit()`,
    ...dokumentTabellen(p, s),
    ...siegelFunktionen(p, s),
  ];
}

/**
 * Wer einen Trigger anlegt, braucht EXECUTE an seiner Funktion; feuern darf er ohne. Die Funktionen mit den Rechten des
 * Eigentümers hängt so nur der Eigentümer an Tabellen, die App nicht an eine eigene.
 * https://www.postgresql.org/docs/16/sql-createtrigger.html
 */
export function nurFuerEigentuemer(p: string, s: string): string {
  return `REVOKE EXECUTE ON FUNCTION ${s}.${p}_audit(), ${s}.${p}_audit_chain_head(), ${s}.${p}_seal() FROM PUBLIC`;
}
