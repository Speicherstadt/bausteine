# shellcheck shell=bash
# Von gemeinsam.sh eingebunden: die Statusdatei $BACKUP_STATE/status.json, Format 1 (README, „Statusdatei“).
# Jeder Lauf ersetzt seinen Teil und lässt den Rest stehen; geschrieben wird daneben und dann umbenannt, damit ein
# Leser nie eine halbe Datei sieht. Ziel und Meldungen stehen ohne Zugangsdaten darin (restic-ziel.sh).

# shellcheck disable=SC2154 # state setzt gemeinsam.sh
status_datei() {
  printf '%s\n' "$state/status.json"
}

jetzt() {
  date -u +%Y-%m-%dT%H:%M:%SZ
}

# Bisheriger Status oder ein leerer; eine kaputte Datei zählt als leer, statt den Lauf scheitern zu lassen. Mit --slurp
# als Ganzes: Eine abgeschnittene Datei mit einem heilen Objekt am Anfang ergäbe sonst zwei Objekte, also kein JSON.
status_alt() {
  jq -cse 'if length == 1 and (.[0] | type == "object" and .format == 1) then .[0] else empty end' "$(status_datei)" 2> /dev/null \
    || printf '{"lastRun":null,"lastSuccess":null,"lastRestoreCheck":null}\n'
}

# status_schreiben <jq-Ausdruck> [jq-Argumente …]: wendet den Ausdruck auf den bisherigen Status an
status_schreiben() {
  local ausdruck="$1" datei tmp
  shift
  datei="$(status_datei)"
  mkdir -p "$state"
  tmp="$(mktemp "$datei.XXXXXX")"
  if status_alt | jq -c --arg jetzt "$(jetzt)" "$@" ". + {format: 1, updatedAt: \$jetzt} | $ausdruck" > "$tmp"; then
    chmod 644 "$tmp"
    mv -f "$tmp" "$datei"
  else
    rm -f "$tmp"
    echo "Statusdatei $datei ließ sich nicht schreiben." >&2
  fi
}

# Kein Ziel gesetzt: ausgeschaltet. Frühere Läufe bleiben zur Auskunft stehen.
status_ausgeschaltet() {
  status_schreiben '.enabled = false | .target = null'
}

# Ziel gesetzt (Start des Zeitplans): eingeschaltet, auch bevor der erste Lauf etwas einträgt
status_eingeschaltet() {
  # shellcheck disable=SC2016 # $ziel ist eine Variable von jq
  status_schreiben '.enabled = true | .target = $ziel' --arg ziel "$(target_without_credentials)"
}

# status_lauf <backup|restore_check> <true|false> <Start, Sekunden seit 1970> <snapshot> <bytes> <meldung>
status_lauf() {
  local art="$1" ok="$2" start="$3" ende
  ende="$(date +%s)"
  # shellcheck disable=SC2016 # $-Namen sind Variablen von jq
  status_schreiben '
    ($start | tonumber) as $s | ($ende | tonumber) as $e
    | {start: ($s | todate), end: ($e | todate), ok: ($ok == "true"), durationSeconds: ($e - $s),
       snapshot: (if $snapshot == "" then null else $snapshot end), message: $meldung} as $lauf
    | .enabled = true | .target = $ziel
    | if $art == "backup" then
        .lastRun = ($lauf + {sizeBytes: (if $bytes == "" then null else ($bytes | tonumber) end)})
        | if $lauf.ok then .lastSuccess = $lauf.end else . end
      else .lastRestoreCheck = $lauf | if $lauf.ok then .lastRestoreCheckSuccess = $lauf.end else . end end' \
    --arg art "$art" --arg ok "$ok" --arg start "$start" --arg ende "$ende" --arg snapshot "$4" \
    --arg bytes "$(grep -x '[0-9]\{1,18\}' <<< "$5" || true)" \
    --arg meldung "$(message_without_credentials <<< "$6" | cut -c1-500)" \
    --arg ziel "$(target_without_credentials)"
  status_melden "$art"
}

# Optional: das Skript der App, das nach jedem Lauf die Statusdatei bekommt (BACKUP_MELDEN <status.json> <art>), etwa um
# den Lauf in ihren eigenen Verlauf einzutragen. Wie die übrigen Skripte direkt aufgerufen, nie über eine Shell, die
# Ausgabe ohne Zugangsdaten. Scheitert es, bleibt es bei einer Meldung: Der Lauf selbst zählt trotzdem. Nach
# BACKUP_MELDEN_TIMEOUT Sekunden wird es angehalten; es läuft unter der Sperre, und hinge es, liefe nie wieder ein Backup.
status_melden() {
  [ -n "${BACKUP_MELDEN:-}" ] || return 0
  local frist
  if ! (app_skript BACKUP_MELDEN) || ! frist="$(zahl BACKUP_MELDEN_TIMEOUT 300)"; then
    echo "Ergebnis nicht gemeldet." >&2
    return 0
  fi
  timeout -k 10 "$frist" "$BACKUP_MELDEN" "$(status_datei)" "$1" 2>&1 | stream_without_credentials >&2 \
    || echo "BACKUP_MELDEN ist fehlgeschlagen; der Lauf selbst zählt trotzdem." >&2
}

# Ende des letzten erfolgreichen Test-Restores in Sekunden seit 1970, leer ohne einen: Ein gescheiterter zählt nicht,
# der nächste Lauf versucht es wieder
letzter_test_restore() {
  status_alt | jq -r '.lastRestoreCheckSuccess // empty | fromdate' 2> /dev/null || true
}

# Die letzten Zeilen einer Fehlerausgabe als eine Meldung. restic --json meldet Abbrüche als
# {"message_type":"exit_error",…,"message":"Fatal: …"}; davon zählt nur die Meldung. Ohne Zugangsdaten schon vor dem
# Kürzen, sonst bliebe von einer Adresse an der Grenze das Passwort ohne das @ stehen, an dem die Regel es erkennt.
last_error() {
  [ -s "$1" ] || {
    echo "Abgebrochen ohne Meldung"
    return
  }
  grep -v '^[[:space:]]*$' "$1" | tail -n 3 \
    | sed 's/^{"message_type":"exit_error".*"message":"\(.*\)"}$/\1/' \
    | tr '\n' ' ' | sed 's/ *$//' | message_without_credentials | cut -c1-500
}
