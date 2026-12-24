/*
 * Was ein Format als erstes liest (seal_formats.new_fields). Ein Siegel deckt nur ab, was die Dokumentfunktion seines
 * Formats liest, und der Abgleich ruft genau diese Funktion auf. Bekommt eine Art eine neue Spalte oder Kindtabelle und
 * dafür ein neues Format, sähe die Prüfung an Zeilen älterer Formate also nicht, wenn jemand dort etwas einträgt. Darum
 * hält <präfix>_seal_format fest, was das neue Format gegenüber dem vorigen neu liest, und die Prüfung verlangt an Zeilen
 * älterer Formate, dass es leer bleibt: eine Spalte NULL oder beim Standardwert, den sie beim Anlegen des Formats hatte
 * (mit ADD COLUMN … DEFAULT trägt Postgres ihn an allen Zeilen ein), eine Kindtabelle ohne Zeile.
 *
 * Gelesen wird über die Dokumentfunktion des späteren Formats, mit ihrer Zuordnung der Kindzeilen und unter den
 * Schlüsseln, die sie schreibt; das folgt dem Umbenennen. Darum muss das Dokument eine neue Spalte unter ihrem Namen
 * führen und eine neue Kindtabelle unter dem Namen der Tabelle; <präfix>_seal_format prüft das an einer vorhandenen Zeile.
 *
 * Vorbild ist Haben (Speicherstadt/haben#2780, drizzle/0480: haben_seal_format, haben_seal_later_problems).
 */

import { SUCHPFAD, TEXTFORM } from "./vorlage.ts";

export function spaetereFelder(p: string, s: string): string[] {
  return [neueFelder(p, s), zuordnung(p, s), probe(p, s), fuerFormat(p, s), spaetereBefunde(p, s)];
}

/*
 * Was die Funktion sig gegenüber vorher neu liest (aus pg_depend; beide mit BEGIN ATOMIC angelegt): je Spalte Tabelle,
 * Feld, bei einer Kindtabelle auch teil, und der Standardwert in der Textform des Dokuments; je Kindtabelle, die vorher
 * gar nicht vorkam, nur tabelle und leer. haupt ist die Tabelle der Art. Erzeugte Spalten fehlen: Sie folgen anderen.
 */
function neueFelder(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_seal_new_fields(haupt regclass, vorher regprocedure, sig regprocedure) RETURNS jsonb
LANGUAGE plpgsql STABLE
${TEXTFORM} ${SUCHPFAD}
AS $$
DECLARE
  neu jsonb := '[]';
  v record;
  wert jsonb;
BEGIN
  FOR v IN
    WITH liest AS (
      SELECT d.objid AS fn, d.refobjid AS rel, d.refobjsubid AS attnum FROM pg_catalog.pg_depend d
       WHERE d.classid = 'pg_catalog.pg_proc'::regclass AND d.objid IN (sig, vorher) AND d.refclassid = 'pg_catalog.pg_class'::regclass
    )
    SELECT l.rel, c.relname::text AS relname, a.attname::text AS attname, format_type(a.atttypid, a.atttypmod) AS typ,
           pg_get_expr(ad.adbin, ad.adrelid) AS standard,
           l.rel = haupt OR EXISTS (SELECT 1 FROM liest m WHERE m.fn = vorher AND m.rel = l.rel) AS bekannt
      FROM (SELECT x.rel, x.attnum FROM liest x WHERE x.fn = sig AND x.attnum > 0
            EXCEPT SELECT y.rel, y.attnum FROM liest y WHERE y.fn = vorher) l
      JOIN pg_catalog.pg_class c ON c.oid = l.rel
      JOIN pg_catalog.pg_attribute a ON a.attrelid = l.rel AND a.attnum = l.attnum AND NOT a.attisdropped AND a.attgenerated = ''
      LEFT JOIN pg_catalog.pg_attrdef ad ON ad.adrelid = a.attrelid AND ad.adnum = a.attnum
     ORDER BY l.rel = haupt DESC, c.relname, a.attnum
  LOOP
    IF NOT v.bekannt THEN
      IF NOT neu @> jsonb_build_array(jsonb_build_object('tabelle', v.relname, 'leer', true)) THEN
        neu := neu || jsonb_build_array(jsonb_build_object('tabelle', v.relname, 'leer', true));
      END IF;
      CONTINUE;
    END IF;
    wert := NULL;
    IF v.standard IS NOT NULL THEN
      BEGIN
        EXECUTE format('SELECT to_jsonb((%s)::%s)', v.standard, v.typ) INTO wert;
      EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION 'Der Standardwert von %.% lässt sich nicht festhalten: %', v.relname, v.attname, SQLERRM USING ERRCODE = 'check_violation';
      END;
    END IF;
    neu := neu || jsonb_build_array(jsonb_build_object('tabelle', v.relname, 'feld', v.attname) || CASE WHEN v.rel = haupt THEN '{}'::jsonb
      ELSE jsonb_build_object('teil', v.relname) END || jsonb_build_object('standard', wert));
  END LOOP;
  RETURN neu;
END;
$$`;
}

/*
 * Die Werte eines späteren Felds im Dokument doc: aus der Zeile selbst oder aus jeder Kindzeile unter teil. Liefert NULL,
 * wenn das Dokument das Feld nicht unter seinem Namen führt; dann ist die Zuordnung unklar (Probe beim Anlegen des Formats).
 */
function zuordnung(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_seal_new_values(doc jsonb, e jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE ${SUCHPFAD} AS $$
  SELECT CASE
    WHEN e ? 'leer' THEN CASE WHEN jsonb_typeof(doc -> (e ->> 'tabelle')) IN ('array', 'object') THEN doc -> (e ->> 'tabelle') END
    WHEN NOT e ? 'teil' THEN CASE WHEN doc ? (e ->> 'feld') THEN jsonb_build_array(doc -> (e ->> 'feld')) END
    WHEN jsonb_typeof(doc -> (e ->> 'teil')) = 'object' THEN
      CASE WHEN doc -> (e ->> 'teil') ? (e ->> 'feld') THEN jsonb_build_array(doc -> (e ->> 'teil') -> (e ->> 'feld')) END
    WHEN jsonb_typeof(doc -> (e ->> 'teil')) = 'array' THEN
      CASE WHEN NOT EXISTS (SELECT 1 FROM jsonb_array_elements(doc -> (e ->> 'teil')) AS z(z) WHERE NOT z.z ? (e ->> 'feld'))
           THEN (SELECT coalesce(jsonb_agg(z.z -> (e ->> 'feld')), '[]') FROM jsonb_array_elements(doc -> (e ->> 'teil')) AS z(z)) END
  END
$$`;
}

/*
 * Gegenprobe: Führt das Dokument von builder jedes neue Feld unter seinem Namen? Geprüft an der zuletzt versiegelten Zeile
 * der Art, eine Spalte einer Kindtabelle an der zuletzt versiegelten Zeile mit Kindzeilen dort: An einer Zeile ohne
 * Kindzeilen stünde jeder Name richtig, und die Prüfung fände einen anders genannten Wert später nie. Gibt es keine
 * solche Zeile, gibt es auch keine Kindzeile eines älteren Formats, an der sich die Spalte füllen ließe.
 */
function probe(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_seal_new_fields_probe(kind text, builder text, neu jsonb) RETURNS void
LANGUAGE plpgsql STABLE ${SUCHPFAD} AS $$
DECLARE
  letzte jsonb;
  doc jsonb;
  e jsonb;
BEGIN
  IF jsonb_array_length(neu) = 0 THEN
    RETURN;
  END IF;
  SELECT ${s}.${p}_seal_build(builder, s.row_id) INTO letzte FROM ${s}.seals s WHERE s.table_name = kind ORDER BY s.id DESC LIMIT 1;
  IF letzte IS NULL THEN
    RETURN;
  END IF;
  FOR e IN SELECT x FROM jsonb_array_elements(neu) AS x LOOP
    doc := letzte;
    IF e ? 'teil' THEN
      SELECT b.doc INTO doc FROM ${s}.seals s
       CROSS JOIN LATERAL (SELECT ${s}.${p}_seal_build(builder, s.row_id) AS doc) b
       WHERE s.table_name = kind AND jsonb_typeof(b.doc -> (e ->> 'teil')) IN ('array', 'object')
         AND b.doc -> (e ->> 'teil') NOT IN ('[]'::jsonb, '{}'::jsonb)
       ORDER BY s.id DESC LIMIT 1;
      IF NOT FOUND THEN
        doc := letzte;
      END IF;
    END IF;
    IF ${s}.${p}_seal_new_values(doc, e) IS NULL THEN
      RAISE EXCEPTION 'Das Dokument von % führt % nicht unter seinem Namen; die Zuordnung ist unklar', builder,
        coalesce((e ->> 'tabelle') || '.' || (e ->> 'feld'), e ->> 'tabelle') USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
END;
$$`;
}

// new_fields für Format nr der Art mit der Dokumentfunktion builder, gegenüber dem Format davor; ohne eines leer
function fuerFormat(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_seal_new_fields_for(kind text, rel regclass, nr integer, builder text) RETURNS jsonb
LANGUAGE plpgsql ${SUCHPFAD} AS $$
DECLARE
  vorher regprocedure;
  neu jsonb;
BEGIN
  IF NOT EXISTS (SELECT FROM ${s}.seal_formats f WHERE f.table_name = kind AND f.format = nr - 1) THEN
    RETURN '[]';
  END IF;
  vorher := (SELECT to_regprocedure(format('${s}.%I(uuid)', f.builder)) FROM ${s}.seal_formats f WHERE f.table_name = kind AND f.format = nr - 1);
  IF vorher IS NULL THEN
    RAISE EXCEPTION 'Die Dokumentfunktion von Format % für % fehlt', nr - 1, kind USING ERRCODE = 'check_violation';
  END IF;
  -- Was sie liest, weiß der Katalog nur bei BEGIN ATOMIC; sonst gälte alles als neu gelesen
  IF (SELECT f.prosqlbody IS NULL FROM pg_catalog.pg_proc f WHERE f.oid = vorher) THEN
    RAISE EXCEPTION 'Die Dokumentfunktion von Format % für % ist nicht mit BEGIN ATOMIC angelegt', nr - 1, kind USING ERRCODE = 'check_violation';
  END IF;
  neu := ${s}.${p}_seal_new_fields(rel, vorher, to_regprocedure(format('${s}.%I(uuid)', builder)));
  PERFORM ${s}.${p}_seal_new_fields_probe(kind, builder, neu);
  RETURN neu;
END;
$$`;
}

/*
 * Befunde an Siegeln des Formats nr: je späterem Format mit new_fields dessen Dokument der Zeile, darin jedes spätere Feld.
 * Fehlt ein Feld im Dokument oder an einer Kindzeile (etwa weggelassen, weil es NULL ist), gilt es dort als leer; eine
 * Kindtabelle ist leer als leere Liste, leeres Objekt, NULL oder ohne Schlüssel. Fehlt die Dokumentfunktion des
 * späteren Formats, meldet das dessen eigener Durchlauf der Prüfung. Mit seal_id nur dieses Siegel, für die Prüfung je
 * Zeile (<präfix>_integrity_rows), wenn eine Dokumentfunktion an einer Zeile scheitert.
 */
function spaetereBefunde(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_seal_later_problems(kind text, nr integer, max_rows integer, seal_id bigint DEFAULT NULL)
RETURNS TABLE (art text, tabelle text, zeile text, seq bigint, befund text)
LANGUAGE sql STABLE ${SUCHPFAD} AS $$
  SELECT DISTINCT 'siegel'::text, kind, s.row_id::text, NULL::bigint, b.befund
    FROM ${s}.seals s
    JOIN ${s}.seal_formats l ON l.table_name = kind AND l.format > nr AND jsonb_array_length(l.new_fields) > 0
   CROSS JOIN LATERAL (SELECT CASE WHEN to_regprocedure(format('${s}.%I(uuid)', l.builder)) IS NOT NULL
                                   THEN ${s}.${p}_seal_build(l.builder, s.row_id) END AS doc) z
   CROSS JOIN LATERAL jsonb_array_elements(l.new_fields) AS e(e)
   CROSS JOIN LATERAL (
     SELECT format('Zeile in %s eingefügt, die das Siegel nicht abdeckt', e.e ->> 'tabelle') AS befund
      WHERE e.e ? 'leer' AND CASE jsonb_typeof(z.doc -> (e.e ->> 'tabelle'))
              WHEN 'array' THEN jsonb_array_length(z.doc -> (e.e ->> 'tabelle')) > 0
              WHEN 'object' THEN z.doc -> (e.e ->> 'tabelle') <> '{}'::jsonb
              ELSE false END
     UNION ALL
     SELECT format('Spalte %s.%s geändert, die das Siegel nicht abdeckt', e.e ->> 'tabelle', e.e ->> 'feld')
      WHERE e.e ? 'feld' AND EXISTS (
        SELECT 1
          FROM jsonb_array_elements(CASE WHEN NOT e.e ? 'teil' THEN jsonb_build_array(z.doc)
                                         WHEN jsonb_typeof(z.doc -> (e.e ->> 'teil')) = 'array' THEN z.doc -> (e.e ->> 'teil')
                                         WHEN jsonb_typeof(z.doc -> (e.e ->> 'teil')) = 'object' THEN jsonb_build_array(z.doc -> (e.e ->> 'teil'))
                                         ELSE '[]'::jsonb END) AS x(x)
         WHERE nullif(x.x -> (e.e ->> 'feld'), 'null'::jsonb) IS NOT NULL
           AND x.x -> (e.e ->> 'feld') IS DISTINCT FROM e.e -> 'standard')
   ) b
   WHERE s.table_name = kind AND s.format = nr AND (seal_id IS NULL OR s.id = seal_id) AND z.doc IS NOT NULL
   ORDER BY 3, 5
   LIMIT max_rows
$$`;
}
