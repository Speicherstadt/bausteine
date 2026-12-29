#!/bin/bash
# Test des Images mit echtem restic: baut das Image und die beiden Beispiele (beispiel/sqlite, beispiel/postgres) und
# spielt Ausschalten, Backup, Test-Restore, Aufbewahrung, Wiederherstellen und Zugangsdaten im Ziel durch.
# Aufruf: images/backup/test/image.sh   Braucht docker; DOCKER_BUILD_ARGS gibt dem Build weitere Optionen mit.
# shellcheck disable=SC1111 # deutsche Anführungszeichen in Meldungen
set -euo pipefail
dir="$(cd "${BASH_SOURCE[0]%/*}/.." && pwd)"
read -r -a bauen <<< "${DOCKER_BUILD_ARGS:-}"
id="backup-test-$$"
tag="speicherstadt-backup-test"

echo "# Baue das Image und die Beispiele …"
docker build -q "${bauen[@]}" -t "$tag" -f "$dir/Containerfile" "$dir" > /dev/null
for app in sqlite postgres; do
  docker build -q "${bauen[@]}" --build-arg BASIS="$tag" -t "$tag-$app" -f "$dir/beispiel/$app/Containerfile" "$dir/beispiel/$app" > /dev/null
done

aufraeumen() {
  docker rm -f "$id-db" "$id-zeitplan" > /dev/null 2>&1 || true
  docker network rm "$id" > /dev/null 2>&1 || true
  docker volume rm "$id-daten" "$id-repo" "$id-state" "$id-repo-pg" "$id-state-pg" > /dev/null 2>&1 || true
}
trap aufraeumen EXIT
nicht() {
  echo "FEHLER: $*" >&2
  exit 1
}
ok() { echo "ok - $*"; }

# Die SQLite-App: Datenbank und Dateien im Volume /daten, Repository und Zustand in eigenen Volumes
EXTRA=()
sq() {
  docker run --rm -i -v "$id-daten:/daten" -v "$id-repo:/repo" -v "$id-state:/var/lib/backup" \
    -e BACKUP_HOST=beispiel -e RESTIC_PASSWORD=test-passwort "${EXTRA[@]}" "$@"
}
an() { sq -e RESTIC_REPOSITORY=/repo "$tag-sqlite" "$@"; }
status() { sq "$tag-sqlite" jq -r "$1" /var/lib/backup/status.json; }

an sh -c 'mkdir -p /daten/dateien && printf Inhalt > /daten/dateien/a.txt'
an sqlite3 /daten/app.db "CREATE TABLE notizen (id INTEGER PRIMARY KEY, text TEXT);
  INSERT INTO notizen (text) VALUES ('eins'), ('zwei');
  CREATE TABLE dateien (name TEXT, sha256 TEXT);
  INSERT INTO dateien VALUES ('a.txt', '$(printf Inhalt | sha256sum | cut -d' ' -f1)');"

echo "# Ausgeschaltet"
out="$(sq "$tag-sqlite" backup.sh)" || nicht "Ohne Ziel endet backup.sh mit einem Fehler"
[[ "$out" == *ausgeschaltet* ]] || nicht "Ohne Ziel sagt backup.sh nicht „ausgeschaltet“: $out"
[ "$(status .enabled)" = false ] || nicht "Ohne Ziel steht enabled nicht auf false"
[ "$(sq "$tag-sqlite" sh -c 'ls -A /repo | wc -l')" = 0 ] || nicht "Ohne Ziel wurde ins Repository geschrieben"
ok "ohne Ziel: nichts gesichert, Status ausgeschaltet, kein Fehler"

docker run -d --name "$id-zeitplan" -v "$id-state:/var/lib/backup" "$tag" > /dev/null
sleep 2
[ "$(docker inspect -f '{{.State.Running}}' "$id-zeitplan")" = true ] || nicht "Der Zeitplan ohne Ziel beendet sich"
start="$(date +%s)"
docker stop -t 20 "$id-zeitplan" > /dev/null
[ $(($(date +%s) - start)) -lt 10 ] || nicht "Der Zeitplan ohne Ziel hält auf SIGTERM nicht sofort an"
ok "Zeitplan ohne Ziel läuft weiter, ohne zu sichern, und hält sofort an"

echo "# Eingeschaltet ohne Passwort"
if sq -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD= "$tag-sqlite" backup.sh > /dev/null 2>&1; then nicht "Ohne Passwort gelingt backup.sh"; fi
[ "$(status .lastRun.ok)" = false ] && [[ "$(status .lastRun.message)" == *Passwort* ]] || nicht "Ohne Passwort fehlt der Grund im Status"
# restore.sh läuft in docker run als PID 1: Seine Fehlermeldung muss ankommen, bevor der Container endet
out="$(sq -e RESTIC_REPOSITORY=/repo -e RESTIC_PASSWORD= "$tag-sqlite" restore.sh latest 2>&1)" && nicht "Ohne Passwort gelingt restore.sh"
[[ "$out" == *Passwort* ]] || nicht "Ohne Passwort nennt restore.sh keinen Grund: ${out:-keine Ausgabe}"
ok "Ziel ohne Passwort: Fehlschlag mit Grund im Status"

echo "# Backup mit Test-Restore"
an backup.sh > /dev/null || nicht "backup.sh scheitert"
[ "$(status .enabled)" = true ] && [ "$(status .lastRun.ok)" = true ] || nicht "Backup nicht als erfolgreich eingetragen"
[ "$(status '.lastRun.sizeBytes > 0 and .lastRun.durationSeconds >= 0 and (.lastRun.snapshot | length) == 8')" = true ] \
  || nicht "Größe, Dauer oder Snapshot fehlen im Status"
[ "$(status .lastSuccess)" = "$(status .lastRun.end)" ] || nicht "lastSuccess ist nicht das Ende des Laufs"
[ "$(status .lastRestoreCheck.ok)" = true ] || nicht "Der erste Test-Restore ist nicht bestanden: $(status .lastRestoreCheck.message)"
[[ "$(status .lastRestoreCheck.message)" == "2 Notizen, 1 Dateien geprüft, 5% der Daten gelesen" ]] \
  || nicht "Zusammenfassung des Test-Restores: $(status .lastRestoreCheck.message)"
[ "$(status .target)" = /repo ] || nicht "Ziel fehlt im Status"
[ "$(an sh -c 'ls -A /var/lib/backup/stand 2>/dev/null | wc -l')" = 0 ] || nicht "Der abgelegte Stand bleibt nach dem Lauf liegen"
an backup-gesund || nicht "backup-gesund meldet nach einem erfolgreichen Backup ungesund"
ok "Backup, Status und Test-Restore mit Stichprobe aus BACKUP_PATHS, Healthcheck gesund"

echo "# Wiederherstellen"
an sh -c 'sqlite3 /daten/app.db "DELETE FROM notizen" && printf "kaputt" > /daten/dateien/a.txt'
out="$(echo nein | an restore.sh latest 2>&1)" && nicht "restore.sh spielt ohne „ja“ ein"
[[ "$out" == *"Abgebrochen, nichts geändert."* ]] || nicht "restore.sh sagt nach „nein“ nicht, dass nichts geändert ist: $out"
[ "$(an sqlite3 /daten/app.db 'SELECT count(*) FROM notizen')" = 0 ] || nicht "restore.sh hat ohne „ja“ etwas geändert"
echo ja | an restore.sh latest > /dev/null || nicht "restore.sh latest scheitert"
[ "$(an sqlite3 /daten/app.db 'SELECT count(*) FROM notizen')" = 2 ] || nicht "Die Notizen sind nicht wiederhergestellt"
[ "$(an cat /daten/dateien/a.txt)" = Inhalt ] || nicht "Die Datei ist nicht wiederhergestellt"
ok "restore.sh fragt nach und stellt Datenbank und Dateien wieder her"

echo "# Stand prüfen meldet einen Fehler"
an sqlite3 /daten/app.db 'DELETE FROM notizen'
an backup.sh > /dev/null || nicht "backup.sh scheitert"
if an restore-check.sh > /dev/null 2>&1; then nicht "Der Test-Restore besteht trotz Fehler von „Stand prüfen“"; fi
[ "$(status .lastRestoreCheck.ok)" = false ] || nicht "Fehlschlag des Test-Restores nicht im Status"
[[ "$(status .lastRestoreCheck.message)" == *"keine Notizen"* ]] || nicht "Grund fehlt im Status: $(status .lastRestoreCheck.message)"
[ "$(status .lastRun.ok)" = true ] || nicht "Der Fehlschlag des Test-Restores lässt das Backup scheitern"
ok "Fehler von „Stand prüfen“ lässt den Test-Restore scheitern und steht im Status"

echo "# Aufbewahrung"
EXTRA=(-e BACKUP_KEEP_DAILY=1 -e BACKUP_KEEP_WEEKLY=0 -e BACKUP_KEEP_MONTHLY=0 -e RESTORE_CHECK_DAYS=0)
an backup.sh > /dev/null || nicht "backup.sh mit eigener Aufbewahrung scheitert"
EXTRA=()
[ "$(an sh -c 'restic snapshots --json | jq length')" = 1 ] || nicht "BACKUP_KEEP_DAILY=1 lässt mehr als einen Stand des Tages stehen"
ok "Aufbewahrung ist einstellbar (ein Stand je Tag bleibt)"
an sh -c 'restic backup --host alter-server --tag beispiel-sqlite /daten/app.db' > /dev/null
[[ "$(an restore.sh 2>&1 < /dev/null)" == *alter-server* ]] || nicht "restore.sh zeigt Stände eines anderen Hosts mit dem Tag nicht"
ok "restore.sh zeigt auch Stände eines anderen Hosts mit dem Tag"

echo "# backup-holen"
an sh -c 'printf "#!/bin/sh\nset -e\nz=\$(mktemp -d)\nbackup-holen /daten/dateien \"\$z\"\ncat \"\$z/daten/dateien/a.txt\"\n" > /tmp/pruefen &&
  chmod +x /tmp/pruefen && BACKUP_PRUEFEN=/tmp/pruefen restore-check.sh' > /dev/null || nicht "backup-holen im Test-Restore scheitert"
[ "$(status .lastRestoreCheck.message)" = "Inhalt, 5% der Daten gelesen" ] || nicht "backup-holen: $(status .lastRestoreCheck.message)"
an sh -c 'printf "#!/bin/sh\nbackup-holen /daten/gibt-es-nicht \"\$(mktemp -d)\"\n" > /tmp/pruefen &&
  chmod +x /tmp/pruefen && BACKUP_PRUEFEN=/tmp/pruefen restore-check.sh' > /dev/null 2>&1 && nicht "backup-holen meldet einen fehlenden Pfad nicht"
[[ "$(status .lastRestoreCheck.message)" == *"/daten/gibt-es-nicht fehlt im Snapshot"* ]] || nicht "backup-holen: $(status .lastRestoreCheck.message)"
ok "backup-holen holt einen Pfad aus dem Snapshot in den Test-Restore und scheitert an einem fehlenden"

echo "# Hängendes Melde-Skript"
start="$(date +%s)"
an sh -c 'printf "#!/bin/sh\nsleep 60\n" > /tmp/melden && chmod +x /tmp/melden &&
  BACKUP_MELDEN=/tmp/melden BACKUP_MELDEN_TIMEOUT=2 RESTORE_CHECK_DAYS=0 backup.sh' > /dev/null 2>&1 \
  || nicht "Ein hängendes Melde-Skript lässt backup.sh scheitern"
[ $(($(date +%s) - start)) -lt 30 ] || nicht "timeout hält ein hängendes Melde-Skript im Image nicht an"
ok "ein hängendes Melde-Skript wird nach BACKUP_MELDEN_TIMEOUT angehalten"

echo "# Angriff: Zugangsdaten im Ziel"
# Ziele, an denen restic sofort scheitert und die Adresse nennt: Go zitiert eine Adresse, die es nicht lesen kann, samt
# Passwort; restic nennt das s3:-Ziel ohne Schlüssel samt Adresse; rclone nennt die Verbindungszeichenkette in eigener
# Form (":sftp,…,pass=…:app"). Ein erreichbarer Port fehlt mit Absicht: restic versuchte es sonst minutenlang.
for ziel in "rest:https://nutzer:ab/GEHEIM-1234@127.0.0.1:9/app" "s3:https://SCHLUESSEL:GEHEIM-1234@127.0.0.1:9/bucket" \
  'rclone::sftp,host=127.0.0.1,port=9,user=nutzer,pass="GEHEIM-1234":app' \
  "rclone::sftp,host=127.0.0.1,port=9,user=nutzer,pass=GEHEIM-1234:app" \
  "rclone::sftp,host=127.0.0.1,port=9,user=O'Brien,pass='a:b,GEHEIM-1234':app" \
  'rclone::sftp,host=127.0.0.1,port=9,user=nutzer,pass="a"":GEHEIM-1234":app'; do
  for befehl in backup.sh restore-check.sh; do
    out="$(sq -e RESTIC_REPOSITORY="$ziel" "$tag-sqlite" "$befehl" 2>&1)" && nicht "$befehl gelingt mit unerreichbarem Ziel"
    datei="$(sq "$tag-sqlite" cat /var/lib/backup/status.json)"
    [[ "$out$datei" != *GEHEIM* ]] || nicht "Zugangsdaten aus $ziel in Ausgabe oder Status von $befehl: $out $datei"
  done
done
[ "$(status .target)" = "rclone::sftp:app" ] || nicht "Ziel im Status: $(status .target)"
if sq "$tag-sqlite" backup-gesund > /dev/null 2>&1; then nicht "backup-gesund meldet nach einem gescheiterten Lauf gesund"; fi
ok "Zugangsdaten aus dem Ziel erscheinen in keiner Ausgabe und keinem Status"

echo "# PostgreSQL"
docker network create "$id" > /dev/null
docker run -d --name "$id-db" --network "$id" --network-alias db -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test \
  -e POSTGRES_DB=app docker.io/library/postgres:18 > /dev/null
for _ in $(seq 60); do
  if docker exec "$id-db" pg_isready -U test -d app > /dev/null 2>&1; then break; fi
  sleep 1
done
sql() { docker exec -i "$id-db" psql -X -At -U test -d app -v ON_ERROR_STOP=1 -c "$1"; }
sleep 1
sql "CREATE TABLE notizen (id serial PRIMARY KEY, text text); INSERT INTO notizen (text) VALUES ('a'), ('b'), ('c')" > /dev/null
pg() {
  docker run --rm -i --network "$id" -v "$id-repo-pg:/repo" -v "$id-state-pg:/var/lib/backup" -e PGHOST=db -e PGUSER=test \
    -e PGPASSWORD=test -e PGDATABASE=app -e BACKUP_HOST=beispiel -e RESTIC_PASSWORD=test-passwort \
    -e RESTIC_REPOSITORY=/repo "$tag-postgres" "$@"
}
pg backup.sh > /dev/null || nicht "backup.sh der PostgreSQL-App scheitert"
pgstatus="$(pg cat /var/lib/backup/status.json)"
[ "$(jq -r '.lastRun.ok and .lastRestoreCheck.ok' <<< "$pgstatus")" = true ] || nicht "Status der PostgreSQL-App: $pgstatus"
[[ "$(jq -r .lastRestoreCheck.message <<< "$pgstatus")" == "Dump eingespielt, 3 Notizen, 5% der Daten gelesen" ]] || nicht "Test-Restore: $pgstatus"
[ "$(sql "SELECT count(*) FROM pg_database WHERE datname LIKE 'app_pruefen_%'")" = 0 ] || nicht "Die Wegwerf-Datenbank bleibt liegen"
sql "DELETE FROM notizen" > /dev/null
echo ja | pg restore.sh latest > /dev/null || nicht "restore.sh der PostgreSQL-App scheitert"
[ "$(sql 'SELECT count(*) FROM notizen')" = 3 ] || nicht "Die Notizen sind nicht wiederhergestellt"
ok "PostgreSQL-App: Backup, Test-Restore in eine Wegwerf-Datenbank, Wiederherstellen"

echo "# Alle Prüfungen bestanden"
