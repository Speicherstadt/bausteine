# shellcheck shell=bash
# Von allen Befehlen des Images eingebunden: Einstellungen, ihre Prüfung und der Aufruf der Skripte der App.
# Was je App anders ist, kommt als Umgebungsvariable (Tabelle im README); im Image steht keine App.
bin="${BASH_SOURCE[0]%/*}"
# Zustand: Statusdatei, Sperre, Fehlerausgabe des letzten Laufs und der Stand der App während des Backups. Der Stand
# liegt unter diesem Pfad im Snapshot; Test-Restore und Wiederherstellen suchen ihn dort, der Pfad bleibt also gleich.
state="${BACKUP_STATE:-/var/lib/backup}"
# shellcheck disable=SC2034 # die einbindenden Skripte nutzen stand
stand="$state/stand"
. "$bin/rclone-ziel.sh"
. "$bin/status.sh"

fail() {
  echo "$*" >&2
  exit 1
}

# Zahl von 0 bis 9999 aus einer Variablen, sonst Abbruch mit Name und Wert
zahl() {
  local name="$1" wert="${!1:-$2}"
  [[ "$wert" =~ ^[0-9]{1,4}$ ]] || fail "$name muss eine Zahl bis 9999 sein, ist aber: $wert"
  printf '%s\n' "$((10#$wert))"
}

# Eingeschaltet ist das Backup mit einem Ziel (restic-ziel.sh); dazu gehört ein Passwort. Fehlt etwas, scheitert der
# Lauf mit einer Meldung im Status, statt ein Backup unter falschem Namen oder ohne Aufbewahrung anzulegen.
einstellungen_pruefen() {
  [ -n "${RESTIC_PASSWORD:-}" ] || [ -n "${RESTIC_PASSWORD_FILE:-}" ] || [ -n "${RESTIC_PASSWORD_COMMAND:-}" ] \
    || fail "Ziel gesetzt, aber kein Passwort: RESTIC_PASSWORD oder RESTIC_PASSWORD_FILE setzen."
  [ -z "${RESTIC_PASSWORD_FILE:-}" ] || [ -r "$RESTIC_PASSWORD_FILE" ] \
    || fail "RESTIC_PASSWORD_FILE ist gesetzt, aber nicht lesbar: $RESTIC_PASSWORD_FILE"
  # Host und Tag stehen an jedem Snapshot; nach ihnen wird aufbewahrt, und latest heißt der neueste Stand dieses Hosts
  [[ "${BACKUP_HOST:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$ ]] \
    || fail "BACKUP_HOST muss gesetzt sein (Buchstaben, Ziffern, . _ -), ist aber: ${BACKUP_HOST:-leer}"
  # Der Tag sagt, welche Stände der App gehören, ohne Standard: Teilten sich zwei Apps im selben Repository einen
  # Tag, löschten die Fristen der einen beim Aufräumen Stände der anderen
  [[ "${BACKUP_TAG:-}" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$ ]] \
    || fail "BACKUP_TAG muss gesetzt sein, am besten auf den Namen der App (Buchstaben, Ziffern, . _ -), ist aber: ${BACKUP_TAG:-leer}"
  # In einer Subshell: Ein exit mitten in einer Umleitung (aufbewahrung > /dev/null) ließe eine Kopie von stdout offen,
  # und ausgabe_schliessen wartete ewig auf das Ende der Ausgabe
  (aufbewahrung > /dev/null)
}

# Optionen für restic forget aus BACKUP_KEEP_DAILY/WEEKLY/MONTHLY/YEARLY (Standard 14/8/12/0), eine je Zeile
aufbewahrung() {
  local art n gesamt=0
  for art in daily weekly monthly yearly; do
    case "$art" in
      daily) n="$(zahl BACKUP_KEEP_DAILY 14)" ;;
      weekly) n="$(zahl BACKUP_KEEP_WEEKLY 8)" ;;
      monthly) n="$(zahl BACKUP_KEEP_MONTHLY 12)" ;;
      yearly) n="$(zahl BACKUP_KEEP_YEARLY 0)" ;;
    esac
    gesamt=$((gesamt + n))
    [ "$n" = 0 ] || printf -- '--keep-%s\n%s\n' "$art" "$n"
  done
  # Ohne jede Frist löschte restic forget nichts oder, je nach Version, alles; beides ist kein Backup
  [ "$gesamt" -gt 0 ] || fail "Aufbewahrung: mindestens eine von BACKUP_KEEP_DAILY, _WEEKLY, _MONTHLY, _YEARLY muss größer als 0 sein."
}

# Ein Skript der App aus einer Variablen (BACKUP_ABLEGEN, BACKUP_EINSPIELEN, BACKUP_PRUEFEN): ein absoluter Pfad zu
# einer ausführbaren Datei. Aufgerufen wird es direkt mit Argumenten, nie über eine Shell: Weder der Pfad noch ein
# Argument wird als Befehl gelesen (Angriffstest in test/ablauf.test.ts).
app_skript() {
  local name="$1" pfad="${!1:-}"
  [[ "$pfad" = /* ]] || fail "$name muss ein absoluter Pfad sein, ist aber: ${pfad:-leer}"
  [ -f "$pfad" ] && [ -x "$pfad" ] || fail "$name nennt keine ausführbare Datei: $pfad"
}

# Snapshot-ID von außen (Aufruf von Hand): latest oder hexadezimal, sonst Abbruch, bevor restic sie sieht
snapshot_pruefen() {
  [[ "$1" =~ ^(latest|[0-9a-f]{8,64})$ ]] || fail "Snapshot muss latest oder eine ID aus restic snapshots sein, ist aber: $1"
}

# Kurze ID des Snapshots: latest heißt der neueste Stand dieses Hosts mit diesem Tag (Filter wirken nur darauf)
snapshot_aufloesen() {
  local filter=()
  [ "$1" != latest ] || filter=(--host "$BACKUP_HOST" --tag "$BACKUP_TAG")
  restic snapshots --json "${filter[@]}" "$1" | { grep -o '"short_id":"[0-9a-f]*"' || true; } | tail -n 1 | cut -d'"' -f4
}

# stdout und stderr des Laufs ohne Zugangsdaten (restic-ziel.sh), stderr zusätzlich in die Datei $1 für den Status.
# Zeile für Zeile, damit Meldungen sofort im Log stehen. ausgabe_schliessen wartet, bis alles geschrieben ist.
ausgabe_filtern() {
  : > "$1"
  exec 3>&2 4>&1
  exec 2> >(stream_without_credentials | tee -a "$1" >&3)
  filter_err=$!
  exec 1> >(stream_without_credentials >&4)
  filter_out=$!
}

ausgabe_schliessen() {
  exec 1>&4 2>&3
  wait "$filter_out" "$filter_err" 2> /dev/null || true
}
