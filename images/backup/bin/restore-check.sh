#!/bin/bash
# Test-Restore: prüft, ob sich ein Backup wirklich einspielen lässt, ohne etwas zu ersetzen.
# backup.sh ruft ihn alle RESTORE_CHECK_DAYS Tage nach einem erfolgreichen Backup auf, von Hand: restore-check.sh [snapshot]
#
#  1. restic check liest einen Teil der Daten im Repository (RESTORE_CHECK_SUBSET, Standard 5%).
#  2. Der Stand der App aus dem Snapshot wird in ein Arbeitsverzeichnis geholt.
#  3. Das Skript der App prüft ihn (BACKUP_PRUEFEN <verzeichnis>), etwa durch Einspielen in eine Wegwerf-Datenbank.
#     Es läuft mit BACKUP_SNAPSHOT und kann einzelne Dateien aus BACKUP_PATHS mit backup-datei <pfad> holen.
#     Seine letzte Zeile auf stdout ist die Zusammenfassung, ein Exit-Code ungleich 0 ein Fehlschlag.
#  4. Das Arbeitsverzeichnis wird gelöscht, das Ergebnis steht in der Statusdatei.
set -euo pipefail
. "${BASH_SOURCE[0]%/*}/gemeinsam.sh"

if ! eingeschaltet; then
  status_ausgeschaltet
  echo "Backup ausgeschaltet: kein Ziel gesetzt (RESTIC_REPOSITORY), also auch kein Test-Restore."
  exit 0
fi

snapshot="${1:-latest}"
start="$(date +%s)"
work="$(mktemp -d)"
ok=false
meldung=""
ausgabe_filtern "$work/fehler.log"
finish() {
  local rc=$?
  ausgabe_schliessen
  if [ "$rc" = 0 ] && [ "$ok" = true ]; then
    status_lauf restore_check true "$start" "$snapshot" "" "$meldung"
    echo "Test-Restore bestanden: $meldung" | stream_without_credentials
  else
    status_lauf restore_check false "$start" "$(grep -x '[0-9a-f]\{8,64\}' <<< "$snapshot" || true)" "" "$(last_error "$work/fehler.log")"
  fi
  rm -rf "$work"
}
trap finish EXIT

snapshot_pruefen "$snapshot"
einstellungen_pruefen
configure_rclone
subset="${RESTORE_CHECK_SUBSET:-5%}"
[[ "$subset" =~ ^([0-9]{1,3}(\.[0-9]{1,2})?%|[0-9]{1,4}/[0-9]{1,4})$ ]] \
  || fail "RESTORE_CHECK_SUBSET muss ein Anteil wie 5% oder 1/10 sein, ist aber: $subset"

echo "Prüfe das Repository (restic check, $subset der Daten) …"
restic check --retry-lock 10m --read-data-subset "$subset" > /dev/null

gesucht="$snapshot"
snapshot="$(snapshot_aufloesen "$gesucht")"
[ -n "$snapshot" ] || fail "Kein Snapshot $gesucht für Host $BACKUP_HOST gefunden."
echo "Hole den Stand aus Snapshot $snapshot …"
restic restore "$snapshot" --target "$work/wurzel" --include "$stand" > /dev/null
[ -d "$work/wurzel$stand" ] || fail "Snapshot $snapshot enthält keinen Stand unter $stand."

if [ -n "${BACKUP_PRUEFEN:-}" ]; then
  app_skript BACKUP_PRUEFEN
  echo "Prüfe den Stand mit dem Skript der App …"
  # Ohne Zusammenfassung zählt ein Exit-Code 0 trotzdem als bestanden
  zusammenfassung="$(BACKUP_SNAPSHOT="$snapshot" "$BACKUP_PRUEFEN" "$work/wurzel$stand" | tail -n 1)" \
    || fail "Stand prüfen hat einen Fehler gemeldet (Snapshot $snapshot)."
  meldung="${zusammenfassung:-Stand geprüft}, $subset der Daten gelesen"
else
  meldung="Stand geholt, ohne Prüfung der App (BACKUP_PRUEFEN nicht gesetzt), $subset der Daten gelesen"
fi
ok=true
