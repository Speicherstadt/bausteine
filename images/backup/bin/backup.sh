#!/bin/bash
# Ein Backup jetzt: das Skript der App legt seinen Stand ab (BACKUP_ABLEGEN), restic sichert ihn verschlüsselt samt
# BACKUP_PATHS, danach räumt restic forget nach der Aufbewahrung auf. Alle RESTORE_CHECK_DAYS Tage (Standard 7, 0 aus)
# folgt auf ein erfolgreiches Backup ein Test-Restore (restore-check.sh). Das Ergebnis steht in der Statusdatei.
# Ohne RESTIC_REPOSITORY ist das Backup ausgeschaltet: Der Status sagt es, und der Aufruf endet ohne Fehler.
set -euo pipefail
. "${BASH_SOURCE[0]%/*}/gemeinsam.sh"

if ! eingeschaltet; then
  status_ausgeschaltet
  echo "Backup ausgeschaltet: kein Ziel gesetzt (RESTIC_REPOSITORY)."
  exit 0
fi

mkdir -p "$state"
# Ein Lauf zur Zeit: Der Stand liegt immer unter demselben Pfad. Ein zweiter Lauf (etwa von Hand vor einem Update,
# während der Zeitplan sichert) wartet bis zu BACKUP_LOCK_WAIT Sekunden (Standard eine Stunde), statt den Stand des
# ersten zu überschreiben.
warten="$(zahl BACKUP_LOCK_WAIT 3600 2>&1)" || {
  status_lauf backup false "$(date +%s)" "" "" "$warten"
  fail "$warten"
}
exec 9> "$state/lock"
flock -w "$warten" 9 || fail "Ein anderes Backup läuft noch, Backup abgebrochen."

start="$(date +%s)"
eingetragen=false
ausgabe_filtern "$state/backup.err"
finish() {
  local rc=$?
  ausgabe_schliessen
  rm -rf "$stand"
  [ "$eingetragen" = true ] || [ "$rc" = 0 ] || status_lauf backup false "$start" "" "" "$(last_error "$state/backup.err")"
}
trap finish EXIT

einstellungen_pruefen
configure_rclone
mapfile -t keep < <(aufbewahrung)
# Ein ungültiger Wert betrifft nur den Test-Restore, das Backup läuft trotzdem
days="$(zahl RESTORE_CHECK_DAYS 7 2> /dev/null)" || {
  echo "RESTORE_CHECK_DAYS muss eine Zahl bis 9999 sein, ist aber: $RESTORE_CHECK_DAYS; der Test-Restore läuft alle 7 Tage." >&2
  days=7
}
# Pfade, die so, wie sie sind, ins Backup gehen (etwa Dateien, die nie geändert werden), durch Leerraum getrennt
# Ein ? davor heißt: fehlt der Pfad, wird er übersprungen (etwa Dateien, die je nach Einstellung woanders liegen); ob er
# fehlen darf, prüft das Skript der App
read -r -a eintraege <<< "${BACKUP_PATHS:-}"
pfade=()
for pfad in "${eintraege[@]}"; do
  optional=false
  [[ "$pfad" != \?* ]] || { optional=true; pfad="${pfad#\?}"; }
  [[ "$pfad" = /* ]] || fail "BACKUP_PATHS: $pfad ist kein absoluter Pfad."
  if [ -e "$pfad" ]; then
    pfade+=("$pfad")
  elif [ "$optional" = true ]; then
    echo "BACKUP_PATHS: $pfad fehlt, übersprungen."
  else
    fail "BACKUP_PATHS: $pfad existiert nicht."
  fi
done
# Ohne Stand der App muss ein Pfad da sein: Ein leerer Snapshot zählte sonst als Erfolg, und die Aufbewahrung räumte
# die Stände mit Daten auf (etwa wenn ein Volume nicht eingehängt ist und alle Pfade ein ? tragen)
[ -n "${BACKUP_ABLEGEN:-}" ] || [ "${#pfade[@]}" -gt 0 ] \
  || fail "Nichts zu sichern: BACKUP_ABLEGEN setzen oder BACKUP_PATHS mit mindestens einem vorhandenen Pfad."

# Beim ersten Lauf das Repository anlegen; ein fehlendes meldet restic mit Exit-Code 10
rc=0
err="$(restic cat config 2>&1 > /dev/null)" || rc=$?
if [ "$rc" = 10 ]; then
  init_repository
elif [ "$rc" != 0 ]; then
  fail "$err"
fi

rm -rf "$stand"
# Nur für diesen Lauf lesbar: Andere lesen status.json aus demselben Volume, der Stand ist die ganze Datenbank
mkdir -m 700 "$stand"
if [ -n "${BACKUP_ABLEGEN:-}" ]; then
  app_skript BACKUP_ABLEGEN
  echo "Lege den Stand der App ab …"
  "$BACKUP_ABLEGEN" "$stand" || fail "Stand ablegen ist fehlgeschlagen (Exit-Code $?), Backup abgebrochen."
  # Ein leerer Stand darf nicht als Backup durchgehen
  [ -n "$(ls -A "$stand")" ] || fail "Stand ablegen hat nichts abgelegt, Backup abgebrochen."
fi

# --retry-lock wartet auf restic-Sperren anderer Zugriffe auf dasselbe Repository (etwa restic snapshots von Hand)
summary="$(restic backup --json --retry-lock 10m --host "$BACKUP_HOST" --tag "$BACKUP_TAG" "$stand" "${pfade[@]}" \
  | grep '"message_type":"summary"')" || fail "restic backup ist fehlgeschlagen, Backup abgebrochen."
snapshot="$(sed -n 's/.*"snapshot_id":"\([0-9a-f]\{8\}\)[0-9a-f]*".*/\1/p' <<< "$summary")"
bytes="$(sed -n 's/.*"total_bytes_processed":\([0-9]*\).*/\1/p' <<< "$summary")"
files="$(sed -n 's/.*"total_files_processed":\([0-9]*\).*/\1/p' <<< "$summary")"
[ -n "$snapshot" ] || fail "restic hat keinen Snapshot gemeldet, Backup abgebrochen."
echo "Snapshot $snapshot: ${files:-?} Dateien, ${bytes:-?} Byte"
# Aufbewahrt wird je Host und Tag; mehrere Instanzen in einem Repository brauchen je einen eigenen BACKUP_HOST. Ohne
# --host: Auch Stände anderer Hosts mit diesem Tag (etwa von vor dem Umstieg einer App, unter dem Hostnamen des Servers)
# werden nach denselben Fristen weniger
restic forget --retry-lock 10m --tag "$BACKUP_TAG" --group-by host,tags "${keep[@]}" --prune
status_lauf backup true "$start" "$snapshot" "$bytes" "${files:-?} Dateien"
eingetragen=true

# Test-Restore, wenn in den letzten RESTORE_CHECK_DAYS Tagen keiner bestand (12 Stunden Spielraum für die Uhrzeit). Sein
# Ergebnis steht für sich im Status, das Backup bleibt erfolgreich.
letzter="$(letzter_test_restore)"
if [ "$days" != 0 ] && { [ -z "$letzter" ] || [ $(($(date +%s) - letzter)) -gt $((days * 86400 - 43200)) ]; }; then
  restore-check.sh "$snapshot" || echo "Test-Restore fehlgeschlagen; das Backup selbst ist erfolgreich." >&2
fi
