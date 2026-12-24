/*
 * Siegel der SQL-Vorlage (vorlage.ts). Versiegelt wird nicht die Zeile, sondern ein Dokument: ein kanonischer Text mit
 * festen Feldnamen und einer Formatversion, den eine Dokumentfunktion beim Festschreiben aus den Tabellen baut. Der Hash
 * geht über diesen Text, er liegt nur anhängbar in seal_documents. Das Siegel prüft sich so ohne Wissen über das heutige
 * Schema; ob die Tabellen noch zum Dokument passen, zeigt der Abgleich in der Prüfung (pruefung.ts), der dieselbe
 * Dokumentfunktion aufruft. Benennt eine Migration eine Spalte um, ändert sich deshalb nur die Dokumentfunktion.
 *
 * Eine Art heißt wie ihre Tabelle bei der Anmeldung und behält den Namen, auch wenn die Tabelle später anders heißt
 * (seals.table_name, seal_formats.table_name). Format 0 ist der Bestand aus der Zeit vor den Dokumenten (umstellung.ts).
 *
 * Binärdaten stehen nicht im Dokument, sondern einmal unter ihrem SHA-256 in seal_contents; im Dokument steht an ihrer
 * Stelle der SHA-256. Als Hex wäre der Text doppelt so groß wie die Datei, und Postgres komprimiert das nicht. Welche
 * Stellen Verweise sind, nennt das Format als JSON-Pfade (seal_formats.content_paths): An der Form ließe sich ein Verweis
 * nicht von Nutzdaten unterscheiden, die zufällig so aussehen.
 */

import { spaetereFelder } from "./spaetere.ts";
import { SUCHPFAD, TEXTFORM } from "./vorlage.ts";

/** Ein JSON-Pfad nur aus Schlüsseln und [*], in der Textform von Postgres: $."anhaenge"[*]."datei" */
const EINFACHER_PFAD = String.raw`^\$(\."([^"\\]|\\.)*"|\[\*\])+$`;

/** Tabellen für Formate, Dokumente und ausgelagerte Inhalte samt ihren Sperren; seals legt die Vorlage selbst an */
export function dokumentTabellen(p: string, s: string): string[] {
  return [
    // Das Präfix gilt für die Tabelle, nicht nur für <präfix>_seal_format: Ein INSERT meldete sonst eine eingebaute Funktion
    // an, die nichts aus der Zeile liest und in keinem Sollbestand der Sperren steht
    `CREATE TABLE ${s}.seal_formats (
  table_name text NOT NULL,
  format integer NOT NULL,
  builder text NOT NULL,
  content_paths jsonpath[] NOT NULL DEFAULT '{}',
  new_fields jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY (table_name, format),
  CONSTRAINT seal_formats_builder_prefix CHECK (starts_with(builder, '${p}_'))
)`,
    `CREATE TABLE ${s}.seal_documents (
  seal_id bigint PRIMARY KEY REFERENCES ${s}.seals (id),
  body text NOT NULL
)`,
    // Der Schlüssel ist eine erzeugte Spalte: Ein Inhalt kann nie unter einem fremden Hash liegen, auch nicht nach einer
    // Änderung an den Triggern vorbei
    `CREATE TABLE ${s}.seal_contents (
  sha256 text GENERATED ALWAYS AS (encode(sha256(content), 'hex')) STORED PRIMARY KEY,
  content bytea NOT NULL
)`,
    ...["seal_formats", "seal_documents", "seal_contents"].flatMap((tabelle) => [
      `CREATE TRIGGER ${tabelle}_append_only BEFORE UPDATE OR DELETE ON ${s}.${tabelle}
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_append_only()`,
      `CREATE TRIGGER ${tabelle}_no_truncate BEFORE TRUNCATE ON ${s}.${tabelle}
  FOR EACH STATEMENT EXECUTE FUNCTION ${s}.${p}_reject_truncate()`,
    ]),
    // Was sich an einem Format nicht mehr heilen ließe, hält die Tabelle selbst, auch bei einem INSERT an
    // <präfix>_seal_format vorbei. Die Nummer: seal_formats ist nur anhängbar, und das höchste Format gilt für neue Siegel;
    // eine frei gewählte bliebe für immer das neueste. Die Verweise: Ein Pfad mit Filter, Methode oder strict kann an
    // einem Dokument scheitern und bräche damit die Prüfung ab, einer aus Schlüsseln und [*] nicht.
    `CREATE FUNCTION ${s}.${p}_seal_format_rules() RETURNS trigger
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  naechstes integer := (SELECT max(f.format) + 1 FROM ${s}.seal_formats f WHERE f.table_name = NEW.table_name);
BEGIN
  IF NEW.format <> naechstes OR (naechstes IS NULL AND NEW.format NOT IN (0, 1)) THEN
    RAISE EXCEPTION 'Formate der Art % zählen fortlaufend, das nächste ist %', NEW.table_name, coalesce(naechstes, 1) USING ERRCODE = 'check_violation';
  END IF;
  IF EXISTS (SELECT FROM unnest(NEW.content_paths::text[]) AS q WHERE q !~ '${EINFACHER_PFAD}') THEN
    RAISE EXCEPTION 'Ein Verweis auf Inhalte ist ein Pfad aus Schlüsseln und [*], etwa $.anhaenge[*].datei' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$`,
    `CREATE TRIGGER seal_formats_rules BEFORE INSERT ON ${s}.seal_formats
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_seal_format_rules()`,
    // Ein Format gilt nur so, wie es in der Kette steht (pruefung.ts)
    `CREATE TRIGGER seal_formats_audit AFTER INSERT OR UPDATE OR DELETE ON ${s}.seal_formats
  FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_audit()`,
  ];
}

/** Funktionen rund um Dokument und Siegel; die Umstellung legt dieselben über eine ältere Vorlage */
export function siegelFunktionen(p: string, s: string): string[] {
  return [...dokument(p, s), versiegeln(p, s), ...bestand(p, s), ...standard(p, s), ...spaetereFelder(p, s), ...format(p, s), ...anmeldung(p, s)];
}

function dokument(p: string, s: string): string[] {
  return [
    // Arten mit ihrer Tabelle und der Spalte zum Festschreiben, gelesen an den Siegel-Triggern statt aus einer Liste: Ein
    // Trigger folgt dem Umbenennen von Tabelle und Spalte, und wer ihn ändert, fällt in der Prüfung der Sperren auf
    `CREATE FUNCTION ${s}.${p}_sealed_relations() RETURNS TABLE (table_name text, relation regclass, locked_column text)
LANGUAGE sql STABLE ${SUCHPFAD} AS $$
  SELECT convert_from(rtrim(g.tgargs, '\\x00'), 'UTF8'), g.tgrelid::regclass, max(a.attname::text)
    FROM pg_trigger g
    LEFT JOIN pg_attribute a ON a.attrelid = g.tgrelid AND a.attnum = g.tgattr[0]
   WHERE g.tgfoid = to_regproc('${s}.${p}_seal') AND NOT g.tgisinternal AND g.tgnargs = 1
   GROUP BY 1, 2
$$`,
    // Ruft eine Dokumentfunktion mit fester Textform auf; NULL, wenn es die Zeile nicht gibt
    `CREATE FUNCTION ${s}.${p}_seal_build(builder text, rid uuid) RETURNS jsonb
LANGUAGE plpgsql STABLE
${TEXTFORM} ${SUCHPFAD}
AS $$
DECLARE
  doc jsonb;
BEGIN
  EXECUTE format('SELECT ${s}.%I($1)', builder) INTO doc USING rid;
  RETURN doc;
END;
$$`,
    // JSON-Pfad zu einem Feld über seine Schlüssel, etwa $."belege"."datei"
    `CREATE FUNCTION ${s}.${p}_seal_path(VARIADIC keys text[]) RETURNS jsonpath
LANGUAGE sql IMMUTABLE ${SUCHPFAD} AS $$
  SELECT ('$' || string_agg('.' || to_json(k)::text, '' ORDER BY i))::jsonpath FROM unnest(keys) WITH ORDINALITY AS u(k, i)
$$`,
    // Die SHA-256 der Inhalte, auf die ein Dokument an den Stellen seines Formats verweist, auch aus Kindzeilen. Steht
    // dort null, gibt es keinen Inhalt. Leer, wenn das Dokument kein JSON ist.
    `CREATE FUNCTION ${s}.${p}_seal_refs(body text, paths jsonpath[]) RETURNS SETOF text
LANGUAGE plpgsql STABLE ${SUCHPFAD} AS $$
BEGIN
  IF cardinality(paths) > 0 AND pg_input_is_valid(body, 'jsonb') THEN
    RETURN QUERY SELECT DISTINCT r #>> '{}'
                   FROM unnest(paths) AS q CROSS JOIN LATERAL jsonb_path_query(body::jsonb, q, '{}', true) AS r
                  WHERE jsonb_typeof(r) = 'string';
  END IF;
END;
$$`,
  ];
}

/**
 * Versiegelt die Zeile mit dem neuesten Format ihrer Art; die Art steht im Argument des Triggers. Inhalte aus der Zeile
 * selbst, auf die das Dokument verweist, legt der Trigger ab; Inhalte aus Kindzeilen legt die App vorher ab.
 */
function versiegeln(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_seal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER ${SUCHPFAD} AS $$
DECLARE
  fmt ${s}.seal_formats;
  body text;
  feld text;
  seal bigint;
BEGIN
  SELECT * INTO fmt FROM ${s}.seal_formats f WHERE f.table_name = TG_ARGV[0] ORDER BY f.format DESC LIMIT 1;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Für % ist kein Format angemeldet', coalesce(TG_ARGV[0], TG_TABLE_NAME) USING ERRCODE = 'check_violation';
  END IF;
  body := ${s}.${p}_seal_build(fmt.builder, NEW.id)::text;
  IF body IS NULL THEN
    RAISE EXCEPTION '% liefert kein Dokument für % %', fmt.builder, fmt.table_name, NEW.id USING ERRCODE = 'check_violation';
  END IF;
  IF cardinality(fmt.content_paths) > 0 THEN
    FOR feld IN SELECT a.attname FROM pg_attribute a
                 WHERE a.attrelid = TG_RELID AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'bytea'::regtype LOOP
      EXECUTE format('INSERT INTO ${s}.seal_contents (content) SELECT ($1).%1$I WHERE encode(sha256(($1).%1$I), ''hex'') IN (SELECT ${s}.${p}_seal_refs($2, $3)) ON CONFLICT DO NOTHING', feld)
        USING NEW, body, fmt.content_paths;
    END LOOP;
    SELECT r INTO feld FROM ${s}.${p}_seal_refs(body, fmt.content_paths) r WHERE NOT EXISTS (SELECT 1 FROM ${s}.seal_contents c WHERE c.sha256 = r) LIMIT 1;
    IF FOUND THEN
      RAISE EXCEPTION 'Das Dokument für % % verweist auf den Inhalt %, der nicht in seal_contents liegt', fmt.table_name, NEW.id, left(feld, 64)
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  -- Zeitpunkt beim Schreiben: now() ist der Beginn der Transaktion, eine früh geöffnete datierte damit zurück. Die Sperre
  -- der Kette hält schon der Eintrag der Zeile im Audit-Log: <präfix>_seal_table meldet die Tabelle auch dort an, und
  -- <art>_audit feuert nach dem Namen vor diesem Trigger. So steigt created_at mit id.
  -- https://www.postgresql.org/docs/16/trigger-definition.html
  INSERT INTO ${s}.seals (table_name, row_id, format, digest, created_at)
  VALUES (fmt.table_name, NEW.id, fmt.format, encode(sha256(convert_to(body, 'UTF8')), 'hex'), clock_timestamp())
  RETURNING id INTO seal;
  INSERT INTO ${s}.seal_documents (seal_id, body) VALUES (seal, body);
  RETURN NULL;
END;
$$`;
}

/** Nur für Format 0, den Bestand aus der Zeit vor den Dokumenten: Der Hash ging dort über die Zeile selbst */
function bestand(p: string, s: string): string[] {
  return [
    `CREATE FUNCTION ${s}.${p}_pick(row_json jsonb, cols jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE ${SUCHPFAD} AS $$
  SELECT coalesce(jsonb_object_agg(k, v), '{}'::jsonb) FROM jsonb_each(row_json) AS e(k, v) WHERE cols ? k
$$`,
    // Der Text, über den der Hash eines Siegels aus dem Bestand ging: sein Dokument mit den Inhalten wieder eingesetzt, wo
    // sein Format einen Verweis nennt (Zeile unter dem Namen der Tabelle, also $."tabelle"."feld"). NULL, wenn ein Inhalt
    // fehlt oder das Dokument kein solches JSON mehr ist; dazu passt kein Siegel.
    `CREATE FUNCTION ${s}.${p}_seal_hashed(body text, paths jsonpath[]) RETURNS text
LANGUAGE plpgsql STABLE
SET bytea_output = 'hex' ${SUCHPFAD}
AS $$
DECLARE
  doc jsonb;
  v record;
  inhalt bytea;
BEGIN
  IF NOT pg_input_is_valid(body, 'jsonb') THEN
    RETURN NULL;
  END IF;
  doc := body::jsonb;
  IF jsonb_typeof(doc) <> 'object' THEN
    RETURN NULL;
  END IF;
  FOR v IN SELECT t.key AS tbl, f.key AS feld, f.value #>> '{}' AS sha256
             FROM jsonb_each(doc) AS t
            CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(t.value) = 'object' THEN t.value ELSE '{}'::jsonb END) AS f
            WHERE jsonb_typeof(f.value) = 'string' AND ${s}.${p}_seal_path(t.key, f.key)::text = ANY (paths::text[]) LOOP
    SELECT c.content INTO inhalt FROM ${s}.seal_contents c WHERE c.sha256 = v.sha256;
    IF NOT FOUND THEN
      RETURN NULL;
    END IF;
    doc := jsonb_set(doc, ARRAY[v.tbl, v.feld], to_jsonb(inhalt));
  END LOOP;
  RETURN doc::text;
END;
$$`,
    // Passen die Tabellen zum Dokument? doc ist, was die Dokumentfunktion heute baut. Bei Format 0 zählen nur die Spalten,
    // die das Siegel damals abdeckte; sie stehen als Schlüssel im Dokument. plpgsql statt SQL mit CASE: Dort rechnet
    // Postgres die Umwandlung nach jsonb schon beim Planen aus, und ein Dokument, das kein JSON mehr ist, bräche die
    // ganze Prüfung ab, statt ein Befund zu sein.
    `CREATE FUNCTION ${s}.${p}_seal_matches(body text, doc jsonb, nr integer) RETURNS boolean
LANGUAGE plpgsql STABLE ${SUCHPFAD} AS $$
DECLARE
  alt jsonb;
BEGIN
  IF doc IS NULL OR NOT pg_input_is_valid(body, 'jsonb') THEN
    RETURN false;
  END IF;
  alt := body::jsonb;
  IF nr > 0 THEN
    RETURN doc = alt;
  END IF;
  IF jsonb_typeof(alt) <> 'object' OR jsonb_typeof(doc) <> 'object' THEN
    RETURN false;
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_each(alt) AS e WHERE jsonb_typeof(e.value) <> 'object' OR jsonb_typeof(doc -> e.key) IS DISTINCT FROM 'object') THEN
    RETURN false;
  END IF;
  RETURN (SELECT coalesce(bool_and(${s}.${p}_pick(doc -> e.key, (SELECT jsonb_agg(k) FROM jsonb_object_keys(e.value) AS k)) = e.value), false)
            FROM jsonb_each(alt) AS e);
END;
$$`,
  ];
}

/** Die Dokumentfunktion, die der Kern als Standard anlegt: Name, Rumpf und ihre Verweise auf Inhalte */
function standard(p: string, s: string): string[] {
  return [
    // Name der Dokumentfunktion, die der Kern anlegt. Passt der Name der Art nicht in die 63 Bytes, die Postgres einem
    // Namen lässt, steht an seiner Stelle der Anfang seines SHA-256.
    `CREATE FUNCTION ${s}.${p}_seal_builder_name(kind text, nr integer) RETURNS text
LANGUAGE sql IMMUTABLE ${SUCHPFAD} AS $$
  SELECT CASE WHEN octet_length(n.voll) <= 63 THEN n.voll
              ELSE format('${p}_doc_%s_%s', left(encode(sha256(convert_to(kind, 'UTF8')), 'hex'), 16), nr) END
    FROM (SELECT format('${p}_doc_%s_%s', kind, nr) AS voll) n
$$`,
    // Der Standard: die Zeile als Dokument, jede Spalte unter ihrem heutigen Namen als Feld. BEGIN ATOMIC bindet die Funktion
    // an die Spalten: Sie folgt dem Umbenennen, die Feldnamen bleiben, und Postgres lehnt es ab, eine Spalte zu löschen oder
    // ihren Typ zu wechseln, solange die Funktion sie liest. Von Binärdaten (bytea) steht der SHA-256 im Dokument, der
    // Verweis auf seal_contents. Mit legacy entsteht die Form von Format 0: die Zeile unter dem Namen der Tabelle. jsonb_build_object nimmt
    // höchstens 100 Argumente, daher die Gruppen. Der Parameter steht als $1 im Rumpf: Unter seinem Namen hätte eine
    // Spalte rid der Tabelle Vorrang, und die Funktion fände keine Zeile.
    `CREATE FUNCTION ${s}.${p}_seal_builder_sql(fn text, rel regclass, legacy text DEFAULT NULL) RETURNS text
LANGUAGE sql STABLE ${SUCHPFAD} AS $$
  SELECT format('CREATE FUNCTION ${s}.%I(rid uuid) RETURNS jsonb LANGUAGE sql STABLE ${SUCHPFAD} BEGIN ATOMIC SELECT %s FROM %s t WHERE t.id = $1; END',
           fn, CASE WHEN legacy IS NULL THEN f.felder ELSE format('jsonb_build_object(%L, %s)', legacy, f.felder) END, rel)
    FROM (
      SELECT coalesce(string_agg(g.teil, ' || ' ORDER BY g.gruppe), '''{}''::jsonb') AS felder
        FROM (
          SELECT a.gruppe, format('jsonb_build_object(%s)', string_agg(format('%L, %s', a.attname,
                   CASE WHEN a.atttypid = 'bytea'::regtype
                        THEN format('encode(sha256(t.%I), ''hex'')', a.attname)
                        ELSE format('t.%I', a.attname) END), ', ' ORDER BY a.attnum)) AS teil
            FROM (SELECT attname, attnum, atttypid, (row_number() OVER (ORDER BY attnum) - 1) / 50 AS gruppe
                    FROM pg_attribute WHERE attrelid = rel AND attnum > 0 AND NOT attisdropped) a
           GROUP BY a.gruppe
        ) g
    ) f
$$`,
    // Die Stellen des Standards, an denen ein Verweis steht: je bytea-Spalte ihr Feld, mit legacy unter dem Namen der Tabelle
    `CREATE FUNCTION ${s}.${p}_seal_paths(rel regclass, legacy text DEFAULT NULL) RETURNS jsonpath[]
LANGUAGE sql STABLE ${SUCHPFAD} AS $$
  SELECT coalesce(array_agg(CASE WHEN legacy IS NULL THEN ${s}.${p}_seal_path(a.attname::text) ELSE ${s}.${p}_seal_path(legacy, a.attname::text) END
                            ORDER BY a.attnum), '{}')
    FROM pg_attribute a
   WHERE a.attrelid = rel AND a.attnum > 0 AND NOT a.attisdropped AND a.atttypid = 'bytea'::regtype
$$`,
  ];
}

function format(p: string, s: string): string[] {
  return [
    // Neues Format für eine Art, ab jetzt für jedes neue Siegel. Ohne builder der Standard mit den heutigen Spalten, etwa
    // nach einer neuen Spalte. Eine eigene Funktion trägt das Präfix, damit sie im Sollbestand der Sperren steht, und ist
    // mit BEGIN ATOMIC angelegt, damit sie an ihren Spalten hängt wie der Standard; contents nennt als JSON-Pfade, wo
    // ihr Dokument auf Inhalte in seal_contents verweist. new_fields hält fest, was es gegenüber dem vorigen Format neu
    // liest (spaetere.ts).
    `CREATE FUNCTION ${s}.${p}_seal_format(kind text, builder text DEFAULT NULL, contents text[] DEFAULT NULL) RETURNS integer
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  rel regclass := (SELECT r.relation FROM ${s}.${p}_sealed_relations() r WHERE r.table_name = kind);
  nr integer := (SELECT coalesce(max(f.format), 0) + 1 FROM ${s}.seal_formats f WHERE f.table_name = kind);
  fn text := builder;
  paths jsonpath[] := coalesce(contents, '{}')::jsonpath[];
  sig regprocedure;
  neu jsonb;
BEGIN
  IF rel IS NULL THEN
    RAISE EXCEPTION 'Die Art % ist nicht versiegelt', kind USING ERRCODE = 'check_violation';
  END IF;
  IF fn IS NULL THEN
    IF contents IS NOT NULL THEN
      RAISE EXCEPTION 'Der Standard nennt seine Verweise selbst; contents gehört zu einer eigenen Dokumentfunktion' USING ERRCODE = 'check_violation';
    END IF;
    fn := ${s}.${p}_seal_builder_name(kind, nr);
    EXECUTE ${s}.${p}_seal_builder_sql(fn, rel);
    paths := ${s}.${p}_seal_paths(rel);
  ELSE
    sig := to_regprocedure(format('${s}.%I(uuid)', fn));
    IF NOT starts_with(fn, '${p}_') OR sig IS NULL
       OR NOT (SELECT f.prorettype = 'jsonb'::regtype AND f.prosqlbody IS NOT NULL FROM pg_proc f WHERE f.oid = sig) THEN
      RAISE EXCEPTION 'Die Dokumentfunktion % muss mit ${p}_ beginnen, eine uuid nehmen, jsonb liefern und mit BEGIN ATOMIC angelegt sein', fn
        USING ERRCODE = 'check_violation';
    END IF;
    -- Ohne Pfade legte der Trigger keinen Inhalt mehr ab und vermisste keinen; wer keine mehr will, sagt es mit '{}'
    IF contents IS NULL AND EXISTS (SELECT FROM ${s}.seal_formats f WHERE f.table_name = kind AND f.format = nr - 1 AND cardinality(f.content_paths) > 0) THEN
      RAISE EXCEPTION 'Das Format davor nennt Verweise auf Inhalte: contents angeben, ohne Verweise als leere Liste' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  neu := ${s}.${p}_seal_new_fields_for(kind, rel, nr, fn);
  INSERT INTO ${s}.seal_formats (table_name, format, builder, content_paths, new_fields) VALUES (kind, nr, fn, paths, neu);
  RETURN nr;
END;
$$`,
  ];
}

function anmeldung(p: string, s: string): string[] {
  return [
    // Lehnt jede Änderung ab; ob die Zeile festgeschrieben ist, entscheidet WHEN am Trigger
    `CREATE FUNCTION ${s}.${p}_reject_locked() RETURNS trigger
LANGUAGE plpgsql ${SUCHPFAD} AS $$
BEGIN
  RAISE EXCEPTION '% % ist festgeschrieben und kann nicht geändert werden', TG_TABLE_NAME, OLD.id USING ERRCODE = 'check_violation';
END;
$$`,
    // Sperre und Siegel-Trigger einer Art. Die Spalte zum Festschreiben steht in WHEN, nicht in einem Argument: WHEN folgt
    // dem Umbenennen, ein Name im Argument liefe ins Leere und die Sperre wäre still offen.
    // Postgres kürzt Namen auf 63 Bytes. Fielen dabei zwei Trigger der Art auf denselben Namen, ersetzte CREATE OR REPLACE
    // den einen still durch den anderen, etwa den Siegel-Trigger; auch die Trigger aus <präfix>_audit_table zählen dazu.
    `CREATE FUNCTION ${s}.${p}_seal_triggers(tbl regclass, kind text, locked_column text) RETURNS void
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  endungen text[] := ARRAY['_audit', '_no_truncate']
    || CASE WHEN locked_column IS NULL THEN ARRAY['_append_only', '_seal'] ELSE ARRAY['_locked', '_seal', '_seal_insert'] END;
BEGIN
  IF (SELECT count(DISTINCT (kind || e)::name) FROM unnest(endungen) AS e) < cardinality(endungen) THEN
    RAISE EXCEPTION 'Der Name % ist zu lang: Postgres kürzt die Namen zweier Trigger der Art auf denselben', kind USING ERRCODE = 'check_violation';
  END IF;
  IF locked_column IS NULL THEN
    EXECUTE format('CREATE OR REPLACE TRIGGER %I BEFORE UPDATE OR DELETE ON %s FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_append_only()',
      kind || '_append_only', tbl);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER INSERT ON %s FOR EACH ROW EXECUTE FUNCTION ${s}.${p}_seal(%L)', kind || '_seal', tbl, kind);
  ELSE
    EXECUTE format('CREATE OR REPLACE TRIGGER %I BEFORE UPDATE OR DELETE ON %s FOR EACH ROW WHEN (OLD.%I IS NOT NULL) EXECUTE FUNCTION ${s}.${p}_reject_locked()',
      kind || '_locked', tbl, locked_column);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER UPDATE OF %I ON %s FOR EACH ROW WHEN (OLD.%I IS NULL AND NEW.%I IS NOT NULL) EXECUTE FUNCTION ${s}.${p}_seal(%L)',
      kind || '_seal', locked_column, tbl, locked_column, locked_column, kind);
    EXECUTE format('CREATE OR REPLACE TRIGGER %I AFTER INSERT ON %s FOR EACH ROW WHEN (NEW.%I IS NOT NULL) EXECUTE FUNCTION ${s}.${p}_seal(%L)',
      kind || '_seal_insert', tbl, locked_column, kind);
  END IF;
END;
$$`,
    // Versiegelt eine Tabelle mit uuid-Spalte id als Art unter ihrem Namen. Ohne locked_column ist jede Zeile ab dem Einfügen
    // fest; mit ihr ab dem Setzen der Spalte, davor bleibt sie änderbar und löschbar (Entwurf). Ohne builder gilt der
    // Standard, die Zeile als Dokument; eine Art mit Kindzeilen meldet ihre eigene Dokumentfunktion an (mit contents, wo
    // ihr Dokument auf Inhalte verweist) und sperrt die Kindzeilen selbst. Audit-Log und TRUNCATE-Sperre inklusive.
    `CREATE FUNCTION ${s}.${p}_seal_table(tbl regclass, locked_column text DEFAULT NULL, builder text DEFAULT NULL, contents text[] DEFAULT NULL)
RETURNS void
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  name text := (SELECT relname FROM pg_class WHERE oid = tbl);
BEGIN
  IF EXISTS (SELECT 1 FROM ${s}.seal_formats f WHERE f.table_name = name) THEN
    RAISE EXCEPTION 'Die Art % ist schon angemeldet', name USING ERRCODE = 'check_violation';
  END IF;
  PERFORM ${s}.${p}_audit_table(tbl);
  PERFORM ${s}.${p}_seal_triggers(tbl, name, locked_column);
  PERFORM ${s}.${p}_seal_format(name, builder, contents);
END;
$$`,
  ];
}
