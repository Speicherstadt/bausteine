#!/bin/bash
# Stellt einen Stand aus dem Backup wieder her: restic holt den Snapshot in ein Arbeitsverzeichnis, das Skript der App
# spielt ihn ein (BACKUP_EINSPIELEN <stand> <wurzel>). <stand> ist der abgelegte Stand, unter <wurzel> liegen die
# Pfade aus BACKUP_PATHS mit ihrem vollen Pfad (<wurzel>/daten/… für /daten/…). Ob die App dafür gestoppt sein muss
# und was ersetzt wird, entscheidet das Skript der App. Einem Snapshot von vor dem Umstieg auf dieses Image fehlt
# <stand>; das Skript der App sucht dann sein altes Format unter <wurzel>.
#
#   restore.sh              verfügbare Stände anzeigen
#   restore.sh latest       oder eine Snapshot-ID; fragt vor dem Einspielen nach
#   restore.sh latest …     weitere Argumente gehen an BACKUP_EINSPIELEN, nach <stand> und <wurzel>
set -euo pipefail
. "${BASH_SOURCE[0]%/*}/gemeinsam.sh"

eingeschaltet || fail "Backup ausgeschaltet: kein Ziel gesetzt (RESTIC_REPOSITORY), nichts wiederherzustellen."
# Fehlermeldungen ohne Zugangsdaten; stdout bleibt ungefiltert, weil die Rückfrage ohne Zeilenende auskommen muss
exec 3>&2 2> >(stream_without_credentials >&3)
fehlerfilter=$!
work=""
# Auf den Filter warten: Als PID 1 (docker run) endete der Container sonst, bevor die letzte Meldung geschrieben ist
aufraeumen() {
  [ -z "$work" ] || rm -rf "$work"
  exec 2>&3
  wait "$fehlerfilter" 2> /dev/null || true
}
trap aufraeumen EXIT
einstellungen_pruefen
configure_rclone

snapshot="${1:-}"
if [ -z "$snapshot" ]; then
  # Alle Hosts mit diesem Tag, auch ältere Stände unter einem anderen Host; einspielen lassen sie sich mit ihrer ID
  restic snapshots --tag "$BACKUP_TAG" | stream_without_credentials
  echo "Aufruf: restore.sh <snapshot-id|latest>; latest ist der neueste Stand von Host $BACKUP_HOST." >&2
  exit 2
fi
snapshot_pruefen "$snapshot"
app_skript BACKUP_EINSPIELEN

printf 'Der Stand aus Snapshot %s wird eingespielt (%s). Fortfahren? [ja/nein] ' "$snapshot" "$BACKUP_EINSPIELEN"
read -r antwort || true
[ "${antwort:-}" = ja ] || fail "Abgebrochen, nichts geändert."

work="$(mktemp -d)"
echo "Hole Snapshot $snapshot …"
# Filter wirken nur auf latest; eine Snapshot-ID gilt unabhängig vom Host
restic restore "$snapshot" --host "$BACKUP_HOST" --tag "$BACKUP_TAG" --target "$work" | stream_without_credentials
[ -d "$work$stand" ] || echo "Hinweis: Im Snapshot fehlt der Stand unter $stand (älter als dieses Image?); das Skript der App sucht unter der Wurzel." >&2
echo "Spiele den Stand ein …"
"$BACKUP_EINSPIELEN" "$work$stand" "$work" "${@:2}" || fail "Stand einspielen ist fehlgeschlagen (Exit-Code $?)."
echo "Fertig."
