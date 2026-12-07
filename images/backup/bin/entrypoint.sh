#!/bin/bash
# Einstiegspunkt des Images. Ohne Argument läuft backup.sh täglich um BACKUP_TIME (HH:MM, Zeitzone TZ). Mit Argument
# wird der Befehl ausgeführt, etwa backup.sh, restore-check.sh, restore.sh latest oder restic snapshots.
set -euo pipefail
. "${BASH_SOURCE[0]%/*}/gemeinsam.sh"
# Ziele über rclone (WebDAV, OneDrive …) brauchen eine Konfiguration, bevor restic startet; das gilt für den
# Zeitplan und für jeden Aufruf von Hand
configure_rclone
if [ "${1:-zeitplan}" != zeitplan ]; then
  exec "$@"
fi
# Als PID 1 beendet nur ein eigener Handler den Container sofort; sleep läuft deshalb im Hintergrund
trap 'exit 0' TERM INT

if ! eingeschaltet; then
  status_ausgeschaltet
  echo "Backup ausgeschaltet: kein Ziel gesetzt. Zum Einschalten RESTIC_REPOSITORY und RESTIC_PASSWORD setzen und neu starten."
  while true; do
    sleep 86400 &
    wait $!
  done
fi
status_eingeschaltet

[[ "${BACKUP_TIME:-}" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] \
  || fail "BACKUP_TIME muss die Form HH:MM haben, ist aber: ${BACKUP_TIME:-leer}"
# Das Log landet in docker logs, im Journal und in Log-Sammlern: Ziel ohne Zugangsdaten
echo "Backup täglich um $BACKUP_TIME (${TZ:-UTC}) nach $(target_without_credentials)"
while true; do
  now="$(date +%s)"
  next="$(date -d "today $BACKUP_TIME" +%s)"
  [ "$next" -gt "$now" ] || next="$(date -d "tomorrow $BACKUP_TIME" +%s)"
  echo "Nächstes Backup: $(date -d "@$next" '+%F %R')"
  sleep $((next - now)) &
  wait $!
  backup.sh || echo "Backup fehlgeschlagen, nächster Versuch zur gewohnten Zeit." >&2
done
