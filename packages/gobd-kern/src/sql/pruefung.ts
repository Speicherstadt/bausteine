/*
 * Prüfung der SQL-Vorlage (vorlage.ts): <präfix>_integrity_problems meldet Befunde zu Kette, Kopf, Formaten, Siegeln und
 * zum Abgleich der Tabellen mit den versiegelten Dokumenten (siegel.ts). Vorbild ist haben_integrity_problems in Haben,
 * zuletzt drizzle/0311 dort (Siegel, die im Audit-Log stehen, aber fehlen), für den Abgleich drizzle/0339.
 */

import { SUCHPFAD } from "./vorlage.ts";

export function pruefung(p: string, s: string): string {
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

${siegelGegenKette(s)}
END;
$$`;
}

function kette(p: string, s: string): string {
  return `  RETURN QUERY
  SELECT 'kette'::text, 'audit_log'::text, c.id::text, c.seq,
    CASE
      WHEN c.seq <> coalesce(c.before_seq, 0) + 1 THEN format('Lücke: auf Eintrag %s folgt %s', coalesce(c.before_seq, 0), c.seq)
      WHEN c.prev_hash IS DISTINCT FROM coalesce(c.before_hash, ${s}.${p}_audit_genesis()) THEN 'Verweis auf den Vorgänger passt nicht'
      ELSE 'Inhalt passt nicht zum Hash'
    END
  FROM (
    SELECT a.id, a.seq, a.prev_hash, a.row_hash, ${s}.${p}_audit_hash(a.prev_hash, a) AS calc,
           lag(a.seq) OVER w AS before_seq, lag(a.row_hash) OVER w AS before_hash
      FROM ${s}.audit_log a
    WINDOW w AS (ORDER BY a.seq)
  ) c
  WHERE c.seq <> coalesce(c.before_seq, 0) + 1
     OR c.prev_hash IS DISTINCT FROM coalesce(c.before_hash, ${s}.${p}_audit_genesis())
     OR c.row_hash IS DISTINCT FROM c.calc
  ORDER BY c.seq
  LIMIT max_rows;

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
  -- austauschen oder eine Art aus der Prüfung nehmen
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
   ORDER BY 2, 4
   LIMIT max_rows;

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
    SELECT f.table_name AS kind, f.format AS nr, f.builder, f.content_paths AS paths, r.relation, r.locked_column,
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
    RETURN QUERY EXECUTE format($q$
      SELECT x.art, %1$L::text, s.row_id::text, NULL::bigint, x.befund
        FROM ${s}.seals s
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
            AND EXISTS (SELECT 1 FROM ${s}.${p}_seal_refs(d.body, %7$L::jsonpath[]) r WHERE NOT EXISTS (SELECT 1 FROM ${s}.seal_contents c WHERE c.sha256 = r))
         UNION ALL
         SELECT 'abgleich', 'Tabellen weichen vom Dokument ab' WHERE z.fest AND d.seal_id IS NOT NULL
            AND NOT ${s}.${p}_seal_matches(d.body, ${s}.${p}_seal_build(%4$L, s.row_id), %5$s)
       ) x
       WHERE s.table_name = %1$L AND s.format = %5$s
       ORDER BY s.id, x.art DESC, x.befund
       LIMIT $1
    $q$, k.kind, k.relation, locked, k.builder, k.nr,
      CASE WHEN k.nr = 0 THEN format('${s}.${p}_seal_hashed(d.body, %L::jsonpath[])', k.paths) ELSE 'd.body' END, k.paths) USING max_rows;
    CONTINUE WHEN NOT k.newest;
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

function siegelGegenKette(s: string): string {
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
  RETURN QUERY
  SELECT 'siegel'::text, s.table_name, s.row_id::text, a.seq,
    CASE WHEN a.id IS NULL THEN 'Siegel fehlt im Audit-Log' ELSE 'Siegel weicht vom Eintrag im Audit-Log ab' END
    FROM ${s}.seals s
    LEFT JOIN ${s}.audit_log a ON a.table_name = 'seals' AND a.row_id = s.id::text AND a.action = 'INSERT'
   WHERE a.id IS NULL
      OR a.new_value ->> 'digest' IS DISTINCT FROM s.digest
      OR coalesce(a.new_value ->> 'format', '0') IS DISTINCT FROM s.format::text
      -- seals.columns gibt es nur nach einer Umstellung (umstellung.ts); dort gilt die Spaltenliste eines alten Siegels weiter
      OR a.new_value -> 'columns' IS DISTINCT FROM to_jsonb(s) -> 'columns'
      OR a.new_value ->> 'row_id' IS DISTINCT FROM s.row_id::text
      OR a.new_value ->> 'table_name' IS DISTINCT FROM s.table_name
   ORDER BY s.id
   LIMIT max_rows;`;
}
