/*
 * Prüfung der SQL-Vorlage (vorlage.ts): <präfix>_integrity_problems meldet Befunde zu Kette, Kopf, Formaten, Siegeln und
 * zum Abgleich der Tabellen mit den versiegelten Dokumenten (siegel.ts). Vorbild ist haben_integrity_problems in Haben,
 * zuletzt drizzle/0311 dort (Siegel, die im Audit-Log stehen, aber fehlen), für den Abgleich drizzle/0339.
 *
 * Kette und Siegel rechnen über die Daten jeder Zeile. Scheitert das an einer (jsonb zu tief für den Stack, \u0000 in
 * json), ist diese Zeile ein Befund mit der Meldung von Postgres, und die Prüfung läuft weiter (<präfix>_integrity_rows);
 * bei den Formaten ist es ein Befund für alle.
 */

import { SUCHPFAD } from "./vorlage.ts";

export function pruefung(p: string, s: string): string[] {
  return [zeilenweise(p, s), problems(p, s)];
}

function problems(p: string, s: string): string {
  // Alle Befunde, je Art höchstens max_rows (NULL: alle). art: kette (Audit-Log), kopf (Kopf der Kette), siegel, abgleich
  return `CREATE FUNCTION ${s}.${p}_integrity_problems(max_rows integer DEFAULT 100)
RETURNS TABLE (art text, tabelle text, zeile text, seq bigint, befund text)
LANGUAGE plpgsql STABLE ${SUCHPFAD} AS $$
DECLARE
  k record;
  locked text;
BEGIN
${kette(p, s)}

${formate(s)}

${siegelJeArt(p, s)}

${siegelGegenKette(p, s)}
END;
$$`;
}

/*
 * Befunde aus abfrage, mit $1 = max_rows und $2 = NULL für alle Zeilen. Scheitert sie, läuft sie Zeile für Zeile, $2 der
 * Schlüssel aus zeilen (schluessel, art, tabelle, zeile, seq, befund); scheitert sie auch an einer Zeile allein, ist das
 * deren Befund, befund mit der Meldung von Postgres dahinter. Gesammelt als jsonb und erst am Ende geliefert: Was RETURN
 * QUERY vor einer Ausnahme schon geliefert hat, nähme die Ausnahme nicht zurück. Einen Abbruch und statement_timeout
 * (query_canceled) fängt WHEN OTHERS nicht, die Prüfung bricht dann ab.
 * https://www.postgresql.org/docs/16/plpgsql-control-structures.html#PLPGSQL-ERROR-TRAPPING
 */
function zeilenweise(p: string, s: string): string {
  return `CREATE FUNCTION ${s}.${p}_integrity_rows(abfrage text, zeilen text, max_rows integer)
RETURNS TABLE (art text, tabelle text, zeile text, seq bigint, befund text)
LANGUAGE plpgsql STABLE ${SUCHPFAD} AS $$
DECLARE
  sammeln text := format('SELECT coalesce(jsonb_agg(q), ''[]'') FROM (%s) q', abfrage);
  alle jsonb;
  einzeln jsonb;
  z record;
BEGIN
  BEGIN
    EXECUTE sammeln INTO alle USING max_rows, NULL::bigint;
  EXCEPTION WHEN OTHERS THEN
    alle := '[]';
    FOR z IN EXECUTE zeilen LOOP
      EXIT WHEN jsonb_array_length(alle) >= max_rows;
      BEGIN
        EXECUTE sammeln INTO einzeln USING max_rows, z.schluessel;
      EXCEPTION WHEN OTHERS THEN
        einzeln := jsonb_build_array(jsonb_build_object('art', z.art, 'tabelle', z.tabelle, 'zeile', z.zeile, 'seq', z.seq,
          'befund', z.befund || ': ' || SQLERRM));
      END;
      alle := alle || einzeln;
    END LOOP;
  END;
  RETURN QUERY SELECT * FROM jsonb_to_recordset(alle) AS x(art text, tabelle text, zeile text, seq bigint, befund text) LIMIT max_rows;
END;
$$`;
}

// Der Vorgänger je Eintrag über den Index auf seq, nicht mit lag(): So lässt sich ein Eintrag auch allein prüfen
function kette(p: string, s: string): string {
  return `  RETURN QUERY SELECT * FROM ${s}.${p}_integrity_rows($k$
  SELECT 'kette'::text AS art, 'audit_log'::text AS tabelle, a.id::text AS zeile, a.seq,
    CASE
      WHEN a.seq <> coalesce(v.seq, 0) + 1 THEN format('Lücke: auf Eintrag %s folgt %s', coalesce(v.seq, 0), a.seq)
      WHEN a.prev_hash IS DISTINCT FROM coalesce(v.row_hash, ${s}.${p}_audit_genesis()) THEN 'Verweis auf den Vorgänger passt nicht'
      ELSE 'Inhalt passt nicht zum Hash'
    END AS befund
    FROM ${s}.audit_log a
    LEFT JOIN LATERAL (SELECT b.seq, b.row_hash FROM ${s}.audit_log b WHERE b.seq < a.seq ORDER BY b.seq DESC LIMIT 1) v ON true
   WHERE ($2 IS NULL OR a.seq = $2)
     AND (a.seq <> coalesce(v.seq, 0) + 1
      OR a.prev_hash IS DISTINCT FROM coalesce(v.row_hash, ${s}.${p}_audit_genesis())
      OR a.row_hash IS DISTINCT FROM ${s}.${p}_audit_hash(a.prev_hash, a))
   ORDER BY a.seq
   LIMIT $1$k$,
    $k$SELECT a.seq AS schluessel, 'kette' AS art, 'audit_log' AS tabelle, a.id::text AS zeile, a.seq, 'Prüfung des Eintrags scheitert' AS befund
         FROM ${s}.audit_log a ORDER BY a.seq$k$, max_rows);

  -- Eine leere Kette hat den Kopf 0 mit dem Vorgänger des ersten Eintrags
  RETURN QUERY
  SELECT 'kopf'::text, 'audit_chain'::text, NULL::text, h.seq,
    CASE
      WHEN h.id IS NULL THEN 'Kopf der Kette fehlt'
      WHEN coalesce(last.seq, 0) IS DISTINCT FROM h.seq THEN format('Kopf steht bei %s, das Audit-Log endet bei %s', h.seq, coalesce(last.seq, 0))
      ELSE 'Kopf passt nicht zum letzten Eintrag'
    END
  FROM (SELECT 1) one
  LEFT JOIN ${s}.audit_chain h ON true
  LEFT JOIN LATERAL (SELECT a.seq, a.row_hash FROM ${s}.audit_log a ORDER BY a.seq DESC LIMIT 1) last ON true
  WHERE h.id IS NULL
     OR coalesce(last.seq, 0) IS DISTINCT FROM h.seq
     OR coalesce(last.row_hash, ${s}.${p}_audit_genesis()) IS DISTINCT FROM h.hash;`;
}

function formate(s: string): string {
  return `  -- Ein Format gilt nur so, wie es in der Kette steht; sonst ließe sich an den Triggern vorbei die Dokumentfunktion
  -- austauschen oder eine Art aus der Prüfung nehmen. Formate sind wenige; scheitert der Vergleich an einem (ein Pfad
  -- zu lang für den Stack), ist das ein Befund für alle.
  BEGIN
    RETURN QUERY
    SELECT 'siegel'::text, coalesce(f.table_name, a.new_value ->> 'table_name'), NULL::text, a.seq,
      CASE
        WHEN f.table_name IS NULL THEN 'Angemeldetes Format fehlt in seal_formats'
        WHEN a.id IS NULL THEN 'Format fehlt im Audit-Log'
        ELSE 'Format weicht vom Eintrag im Audit-Log ab'
      END
      FROM ${s}.seal_formats f
      FULL JOIN (SELECT * FROM ${s}.audit_log WHERE table_name = 'seal_formats' AND action = 'INSERT') a
        ON a.new_value ->> 'table_name' = f.table_name AND a.new_value ->> 'format' = f.format::text
     WHERE f.table_name IS NULL OR a.id IS NULL OR a.new_value ->> 'builder' IS DISTINCT FROM f.builder
        OR a.new_value -> 'content_paths' IS DISTINCT FROM to_jsonb(f.content_paths)
        OR coalesce(a.new_value -> 'new_fields', '[]') IS DISTINCT FROM f.new_fields
     ORDER BY 2, 4
     LIMIT max_rows;
  EXCEPTION WHEN OTHERS THEN
    RETURN QUERY SELECT 'siegel'::text, 'seal_formats'::text, NULL::text, NULL::bigint, 'Prüfung der Formate scheitert: ' || SQLERRM;
  END;

  RETURN QUERY
  SELECT 'siegel'::text, s.table_name, s.row_id::text, NULL::bigint, 'Format des Siegels ist nicht angemeldet'::text
    FROM ${s}.seals s
   WHERE NOT EXISTS (SELECT 1 FROM ${s}.seal_formats f WHERE f.table_name = s.table_name AND f.format = s.format)
   ORDER BY s.id
   LIMIT max_rows;`;
}

/*
 * Je Art und Format: das Siegel gegen sein Dokument (ohne Blick auf die Tabellen; bei Format 0 mit den Inhalten wieder
 * eingesetzt), die Inhalte, auf die es an den Stellen seines Formats verweist, dann die Tabellen gegen das Dokument.
 * Fehlt die Zeile oder ist ihre Festschreibung aufgehoben, steht nur das da; so behält ein Siegel aus dem Bestand, das
 * schon vor der Umstellung gebrochen war, denselben Befund. Mit dem neuesten Format je Art außerdem neuestesFormat().
 */
function siegelJeArt(p: string, s: string): string {
  return `  FOR k IN
    SELECT f.table_name AS kind, f.format AS nr, f.builder, r.relation, r.locked_column,
           f.format = max(f.format) OVER (PARTITION BY f.table_name) AS newest
      FROM ${s}.seal_formats f
      LEFT JOIN ${s}.${p}_sealed_relations() r ON r.table_name = f.table_name
     ORDER BY f.table_name, f.format
  LOOP
    -- seal_formats nimmt nur Funktionen mit Präfix; eine andere kam an der Einschränkung vorbei hinein
    IF NOT starts_with(k.builder, '${p}_') THEN
      RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, format('Dokumentfunktion %s trägt nicht das Präfix ${p}_', k.builder);
    END IF;
    IF k.relation IS NULL THEN
      IF k.newest THEN
        RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, 'Siegel-Trigger der Art fehlt'::text;
      END IF;
      CONTINUE;
    END IF;
    IF to_regprocedure(format('${s}.%I(uuid)', k.builder)) IS NULL THEN
      RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, format('Dokumentfunktion %s fehlt', k.builder);
      CONTINUE;
    END IF;
    -- Die Anmeldung verlangt BEGIN ATOMIC; wer die Funktion danach mit dem Rumpf als Text neu anlegt, löst sie von ihren
    -- Spalten: Sie folgte keinem Umbenennen mehr, und die nächste Schemaänderung bräche die Prüfung ab.
    IF (SELECT f.prosqlbody IS NULL FROM pg_proc f WHERE f.oid = to_regprocedure(format('${s}.%I(uuid)', k.builder))) THEN
      RETURN QUERY SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint,
        format('Dokumentfunktion %s ist nicht mit BEGIN ATOMIC angelegt', k.builder);
    END IF;
    locked := CASE WHEN k.locked_column IS NULL THEN 'true' ELSE format('t.%I IS NOT NULL', k.locked_column) END;
    -- Scheitert die Dokumentfunktion an einer Zeile, ist das ihr einziger Befund. Die Pfade des Formats liest die Abfrage
    -- selbst: Als Text eingesetzt, bräche ein Pfad, der zu lang für den Stack ist, die Prüfung schon hier ab.
    RETURN QUERY SELECT * FROM ${s}.${p}_integrity_rows(format($q$
      SELECT x.art, %1$L::text AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq, x.befund
        FROM ${s}.seals s
       CROSS JOIN (SELECT f.content_paths AS paths FROM ${s}.seal_formats f WHERE f.table_name = %1$L AND f.format = %5$s) fp
        LEFT JOIN ${s}.seal_documents d ON d.seal_id = s.id
        LEFT JOIN %2$s t ON t.id = s.row_id
       CROSS JOIN LATERAL (SELECT t.id IS NOT NULL AS da, t.id IS NOT NULL AND (%3$s) AS fest) z
       CROSS JOIN LATERAL (
         SELECT 'siegel'::text AS art, 'Versiegelter Datensatz fehlt'::text AS befund WHERE NOT z.da
         UNION ALL
         SELECT 'siegel', 'Festschreibung aufgehoben' WHERE z.da AND NOT z.fest
         UNION ALL
         SELECT 'siegel', 'Dokument zum Siegel fehlt' WHERE z.fest AND d.seal_id IS NULL
         UNION ALL
         SELECT 'siegel', 'Inhalt passt nicht zum Siegel' WHERE z.fest AND d.seal_id IS NOT NULL
            AND encode(sha256(convert_to(%6$s, 'UTF8')), 'hex') IS DISTINCT FROM s.digest
         UNION ALL
         SELECT 'siegel', 'Inhalt zum Dokument fehlt' WHERE z.fest AND d.seal_id IS NOT NULL
            AND EXISTS (SELECT 1 FROM ${s}.${p}_seal_refs(d.body, fp.paths) r WHERE NOT EXISTS (SELECT 1 FROM ${s}.seal_contents c WHERE c.sha256 = r))
         UNION ALL
         SELECT 'abgleich', 'Tabellen weichen vom Dokument ab' WHERE z.fest AND d.seal_id IS NOT NULL
            AND NOT ${s}.${p}_seal_matches(d.body, ${s}.${p}_seal_build(%4$L, s.row_id), %5$s)
       ) x
       WHERE s.table_name = %1$L AND s.format = %5$s AND ($2 IS NULL OR s.id = $2)
       ORDER BY s.id, x.art DESC, x.befund
       LIMIT $1
    $q$, k.kind, k.relation, locked, k.builder, k.nr, CASE WHEN k.nr = 0 THEN '${s}.${p}_seal_hashed(d.body, fp.paths)' ELSE 'd.body' END),
      format($q$SELECT s.id AS schluessel, 'siegel' AS art, %1$L AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq,
                       'Prüfung der Zeile scheitert' AS befund
                  FROM ${s}.seals s WHERE s.table_name = %1$L AND s.format = %2$s ORDER BY s.id$q$, k.kind, k.nr),
      max_rows);
    -- Was erst ein späteres Format liest, bleibt an den Zeilen dieses Formats leer (spaetere.ts)
    IF NOT k.newest THEN
      -- Scheitert die Dokumentfunktion des späteren Formats an einer Zeile, ist das deren Befund, nicht das Ende der Prüfung
      RETURN QUERY SELECT * FROM ${s}.${p}_integrity_rows(
        format('SELECT * FROM ${s}.${p}_seal_later_problems(%L, %s, $1, $2)', k.kind, k.nr),
        format($q$SELECT s.id AS schluessel, 'siegel' AS art, %1$L AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq,
                         'Prüfung späterer Felder scheitert' AS befund
                    FROM ${s}.seals s WHERE s.table_name = %1$L AND s.format = %2$s ORDER BY s.id$q$, k.kind, k.nr),
        max_rows);
      CONTINUE;
    END IF;
${neuestesFormat(s)}
  END LOOP;`;
}

/** Nur mit dem neuesten Format einer Art: festgeschriebene Zeilen ohne Siegel, Spalten der Tabelle außerhalb des Dokuments */
function neuestesFormat(s: string): string {
  return `    RETURN QUERY EXECUTE format($q$
      SELECT 'siegel'::text, %1$L::text, t.id::text, NULL::bigint, 'Festgeschrieben, aber ohne Siegel'::text
        FROM %2$s t
       WHERE %3$s
         AND NOT EXISTS (SELECT 1 FROM ${s}.seals s WHERE s.table_name = %1$L AND s.row_id = t.id)
       ORDER BY t.id
       LIMIT $1
    $q$, k.kind, k.relation, locked) USING max_rows;
    -- Die Sperre hält die ganze Zeile fest, also gehört jede Spalte der Tabelle ins Dokument; eine neue steht dort erst
    -- mit einem neuen Format (<präfix>_seal_format). Welche Spalten die Funktion liest, weiß der Katalog (pg_depend),
    -- weil sie mit BEGIN ATOMIC angelegt ist; die Zeile als Ganzes (to_jsonb(t)) zählt nicht, ihre Feldnamen folgten
    -- dem Umbenennen. Ob eine gelesene Spalte auch im Ergebnis steht, weiß der Katalog nicht.
    RETURN QUERY
    SELECT 'siegel'::text, k.kind::text, NULL::text, NULL::bigint, format('Spalte %s steht nicht im Dokument', a.attname)
      FROM pg_attribute a
     WHERE a.attrelid = k.relation AND a.attnum > 0 AND NOT a.attisdropped
       AND NOT EXISTS (
         SELECT 1 FROM pg_depend d
          WHERE d.classid = 'pg_proc'::regclass AND d.objid = to_regprocedure(format('${s}.%I(uuid)', k.builder))
            AND d.refclassid = 'pg_class'::regclass AND d.refobjid = k.relation AND d.refobjsubid = a.attnum)
     ORDER BY a.attnum;`;
}

function siegelGegenKette(p: string, s: string): string {
  return `  -- Jedes Siegel aus der Kette gibt es noch: Wer eine festgeschriebene Zeile samt Siegel an den Triggern vorbei löscht,
  -- hinterlässt keine Zeile, von der die Prüfungen oben ausgehen. Der Eintrag des Siegels im Audit-Log bleibt, seals ist
  -- nur anhängbar; ihn zu löschen reißt eine Lücke in die Kette.
  RETURN QUERY
  SELECT 'siegel'::text, a.new_value ->> 'table_name', a.new_value ->> 'row_id', a.seq, 'Siegel fehlt, steht aber im Audit-Log'::text
    FROM ${s}.audit_log a
   WHERE a.table_name = 'seals' AND a.action = 'INSERT'
     AND NOT EXISTS (SELECT 1 FROM ${s}.seals s WHERE s.id::text = a.row_id)
   ORDER BY a.seq
   LIMIT max_rows;

  -- Ein Siegel gilt nur so, wie es in der Kette steht. Einträge aus der Zeit vor den Dokumenten nennen kein Format: Format 0.
  RETURN QUERY SELECT * FROM ${s}.${p}_integrity_rows($q$
  SELECT 'siegel'::text AS art, s.table_name AS tabelle, s.row_id::text AS zeile, a.seq,
    CASE WHEN a.id IS NULL THEN 'Siegel fehlt im Audit-Log' ELSE 'Siegel weicht vom Eintrag im Audit-Log ab' END AS befund
    FROM ${s}.seals s
    LEFT JOIN ${s}.audit_log a ON a.table_name = 'seals' AND a.row_id = s.id::text AND a.action = 'INSERT'
   WHERE ($2 IS NULL OR s.id = $2)
     AND (a.id IS NULL
      OR a.new_value ->> 'digest' IS DISTINCT FROM s.digest
      OR coalesce(a.new_value ->> 'format', '0') IS DISTINCT FROM s.format::text
      -- seals.columns gibt es nur nach einer Umstellung (umstellung.ts); dort gilt die Spaltenliste eines alten Siegels weiter
      OR a.new_value -> 'columns' IS DISTINCT FROM to_jsonb(s) -> 'columns'
      OR a.new_value ->> 'row_id' IS DISTINCT FROM s.row_id::text
      OR a.new_value ->> 'table_name' IS DISTINCT FROM s.table_name)
   ORDER BY s.id
   LIMIT $1$q$,
    $q$SELECT s.id AS schluessel, 'siegel' AS art, s.table_name AS tabelle, s.row_id::text AS zeile, NULL::bigint AS seq,
              'Prüfung des Siegels gegen das Audit-Log scheitert' AS befund
         FROM ${s}.seals s ORDER BY s.id$q$, max_rows);`;
}
