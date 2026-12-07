# Backup-Image

Gemeinsames Backup der Apps der Speicherstadt als Container-Image: verschlüsselt mit [restic](https://restic.net),
Ziele über restic selbst oder [rclone](https://rclone.org), täglicher Zeitplan, Sperre gegen zwei Läufe, einstellbare
Aufbewahrung, Statusdatei und regelmäßiger Test-Restore. Was je App anders ist, bringt die App als drei Skripte mit:
**Stand ablegen**, **Stand einspielen** und **Stand prüfen**. Im Image steht keine App.

Abgeleitet aus `haben-backup` ([Speicherstadt/haben](https://github.com/Speicherstadt/haben), `deploy/backup`, Stand
`6778bfa`): Ziel- und Meldungsfilter (`restic-ziel.sh`, `rclone-ziel.sh`) samt Tests, Sperre, Zeitplan und Ablauf des
Test-Restores. Die Aufbewahrung je Frist und den Gedanken einer Statusdatei für andere Programme hat es von Kontexts
`deploy/backup.sh` und `backup-control.sh`.

## Ein- und ausschalten

Ohne `RESTIC_REPOSITORY` ist das Backup **ausgeschaltet**: Nichts wird gesichert, kein Aufruf scheitert, und die
Statusdatei sagt `"enabled": false`. Eingeschaltet wird es mit Ziel und Passwort (`RESTIC_REPOSITORY` und
`RESTIC_PASSWORD` oder `RESTIC_PASSWORD_FILE`) und einem Neustart des Containers. Ein Ziel ohne Passwort ist ein Fehler
mit Grund im Status.

## Einbinden

Die App baut ein eigenes Image auf diesem, mit ihren Programmen (etwa `pg_dump` in der Version ihres Servers) und ihren
drei Skripten. Vollständige Beispiele für eine SQLite- und eine PostgreSQL-App liegen unter [`beispiel/`](beispiel).

```dockerfile
FROM ghcr.io/speicherstadt/backup:0.1
RUN apt-get update && apt-get install -y --no-install-recommends sqlite3 && rm -rf /var/lib/apt/lists/*
COPY ablegen einspielen pruefen /opt/app-backup/
ENV BACKUP_ABLEGEN=/opt/app-backup/ablegen BACKUP_EINSPIELEN=/opt/app-backup/einspielen \
    BACKUP_PRUEFEN=/opt/app-backup/pruefen BACKUP_PATHS=/daten/dateien BACKUP_TAG=meine-app
```

```yaml
# compose.yml der App
backup:
  image: meine-app-backup
  environment:
    RESTIC_REPOSITORY: ${RESTIC_REPOSITORY:-}   # leer: ausgeschaltet
    RESTIC_PASSWORD: ${RESTIC_PASSWORD:-}
    BACKUP_HOST: meine-app
  volumes: [daten:/daten, backup-zustand:/var/lib/backup]
```

### Die drei Skripte der App

Das Image ruft sie direkt mit Argumenten auf, nie über eine Shell; sie laufen mit der Umgebung des Containers.
Exit-Code 0 heißt Erfolg, alles andere Fehlschlag, und die letzten Zeilen auf stderr werden die Meldung im Status.

| Variable | Aufruf | Aufgabe |
| --- | --- | --- |
| `BACKUP_ABLEGEN` | `ablegen <verzeichnis>` | Einen konsistenten Stand in das leere Verzeichnis schreiben (`VACUUM INTO`, `pg_dump`). Legt es nichts ab, scheitert das Backup. |
| `BACKUP_EINSPIELEN` | `einspielen <stand> <wurzel>` | Den Stand aus dem Snapshot einspielen. Unter `<wurzel>` liegen die Pfade aus `BACKUP_PATHS` mit vollem Pfad (`<wurzel>/daten/…`). Ob die App dafür gestoppt sein muss, prüft das Skript. Snapshots von vor dem Umstieg fehlt `<stand>`; ihr altes Format liegt unter `<wurzel>`. |
| `BACKUP_PRUEFEN` | `pruefen <stand>` | Im Test-Restore prüfen, ob der Stand taugt (etwa in eine Wegwerf-Datenbank einspielen). Die letzte Zeile auf stdout ist die Zusammenfassung. Mit `backup-datei <pfad>` holt es einzelne Dateien aus dem Snapshot (`BACKUP_SNAPSHOT`). |

Fehlt `BACKUP_PRUEFEN`, prüft der Test-Restore nur das Repository und holt den Stand zurück. Pfade, die so, wie sie
sind, ins Backup gehen (Dateien, die nie geändert werden), stehen in `BACKUP_PATHS` statt im Stand.

## Einstellungen

| Variable | Standard | |
| --- | --- | --- |
| `RESTIC_REPOSITORY` | – | Ziel (`/backups`, `sftp:…`, `s3:…`, `rest:…`, `rclone:<abschnitt>:<pfad>`); leer heißt ausgeschaltet |
| `RESTIC_PASSWORD` / `RESTIC_PASSWORD_FILE` | – | Passwort des Repositorys |
| `BACKUP_HOST` | – | Name der Installation an jedem Snapshot; je Instanz in einem Repository ein eigener |
| `BACKUP_TAG` | `backup` | Tag an jedem Snapshot; aufbewahrt wird je Host und Tag |
| `BACKUP_PATHS` | – | Weitere Pfade, durch Leerraum getrennt |
| `BACKUP_KEEP_DAILY` / `_WEEKLY` / `_MONTHLY` / `_YEARLY` | 14 / 8 / 12 / 0 | Aufbewahrung; 0 heißt diese Frist nicht. Kontext: die Standards; Haben: 14 / 0 / 24 / 11 |
| `BACKUP_TIME` | `03:15` | Uhrzeit des täglichen Backups, Zeitzone `TZ` (`Europe/Berlin`) |
| `RESTORE_CHECK_DAYS` | 7 | Abstand der Test-Restores in Tagen, 0 aus |
| `RESTORE_CHECK_SUBSET` | `5%` | Anteil der Daten, den `restic check` im Test-Restore liest |
| `BACKUP_LOCK_WAIT` | 3600 | Sekunden, die ein zweiter Lauf auf den ersten wartet |
| `BACKUP_STATE` | `/var/lib/backup` | Statusdatei, Sperre, Fehlerausgabe; ein Volume, damit der Status Neustarts übersteht |
| `RCLONE_CONFIG` | `$BACKUP_STATE/rclone.conf` | Konfiguration für `rclone:`-Ziele, Modus 600 |

## Befehle

| Befehl | |
| --- | --- |
| (keiner) | Zeitplan: `backup.sh` täglich um `BACKUP_TIME`; ausgeschaltet nur der Status |
| `backup.sh` | Ein Backup jetzt; alle `RESTORE_CHECK_DAYS` Tage folgt ein Test-Restore |
| `restore-check.sh [snapshot]` | Test-Restore jetzt, ersetzt nichts |
| `restore.sh` / `restore.sh <snapshot\|latest>` | Stände anzeigen / nach Rückfrage einspielen |
| `restic …` | restic direkt, etwa `restic snapshots` |

## Statusdatei

`$BACKUP_STATE/status.json`, Format 1, nach jedem Lauf ersetzt (daneben geschrieben und umbenannt). Andere Programme
(App, Steuerzentrale, Monitoring) lesen sie aus dem Volume; das Paket `betrieb`
([#40](https://github.com/Speicherstadt/bausteine/issues/40)) soll das Format mit Schema übernehmen.

```json
{
  "format": 1,
  "enabled": true,
  "target": "rest:https://backup.example/app",
  "updatedAt": "2026-12-07T03:16:02Z",
  "lastRun": { "start": "2026-12-07T03:15:00Z", "end": "2026-12-07T03:15:40Z", "ok": true, "durationSeconds": 40,
               "sizeBytes": 73400320, "snapshot": "a1b2c3d4", "message": "1532 Dateien" },
  "lastSuccess": "2026-12-07T03:15:40Z",
  "lastRestoreCheck": { "start": "2026-12-07T03:15:41Z", "end": "2026-12-07T03:16:02Z", "ok": true, "durationSeconds": 21,
                        "snapshot": "a1b2c3d4", "message": "Dump eingespielt, 3 Notizen, 5% der Daten gelesen" }
}
```

| Feld | |
| --- | --- |
| `enabled` | `false` ohne Ziel; frühere Läufe bleiben dann zur Auskunft stehen |
| `target` | Ziel ohne Zugangsdaten, `null` wenn ausgeschaltet |
| `lastRun` | Letztes Backup, auch ein gescheitertes; `sizeBytes` ist die Größe des gesicherten Stands, nicht des Repositorys |
| `lastSuccess` | Ende des letzten erfolgreichen Backups, für „veraltet“ |
| `lastRestoreCheck` | Letzter Test-Restore, `null` ohne einen |

Zeiten in UTC, Meldungen höchstens 500 Zeichen und ohne Zugangsdaten. Gegenüber Kontexts heutigem `status.json`
fehlen `state` (läuft gerade), `nextRun`, `warnGb` und `schedule`, die die Steuerung auf dem Host betreffen; `lastRun`
heißt gleich, hat aber `ok` immer und dazu Dauer, Größe und Snapshot.

## Sicherheit

- Zugangsdaten im Ziel (Nutzer und Passwort einer Adresse, Parameter einer rclone-Verbindungszeichenkette) erscheinen
  in keiner Ausgabe, keiner Fehlerdatei und keinem Status: Die Ausgaben von Backup, Test-Restore und Zeitplan, die
  Fehlerausgabe von `restore.sh` und alles, was restic dort ausgibt, laufen Zeile für Zeile durch denselben Filter. Er
  erkennt auch die Form, in der rclone selbst das Ziel nennt.
- Skripte der App, Snapshot-IDs und Pfade gehen nur als Argumente weiter, nie durch eine Shell; eine Snapshot-ID von
  Hand muss `latest` oder hexadezimal sein.

## Prüfen

`bun run test` prüft Filter und Abläufe mit einem Ersatz für restic (`test/*.test.ts`). `test/image.sh` baut das Image
und beide Beispiele und spielt alles mit echtem restic und rclone durch, PostgreSQL inklusive; es braucht Docker und
läuft im Workflow „Backup-Image“ (`.github/workflows/backup-image.yml`), der das Image nach dem Merge auch veröffentlicht.
