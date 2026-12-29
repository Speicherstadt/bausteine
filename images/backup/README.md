# Backup-Image

Gemeinsames Backup der Apps der Speicherstadt als Container-Image: verschlüsselt mit [restic](https://restic.net),
Ziele über restic selbst oder [rclone](https://rclone.org), täglicher Zeitplan, Sperre gegen zwei Läufe, einstellbare
Aufbewahrung, Statusdatei und regelmäßiger Test-Restore. Was je App anders ist, bringt die App als Skripte mit:
**Stand ablegen**, **Stand einspielen** und **Stand prüfen**. Im Image steht keine App.

Abgeleitet aus `haben-backup` ([Speicherstadt/haben](https://github.com/Speicherstadt/haben), `deploy/backup`, Stand
`6778bfa`): Ziel- und Meldungsfilter (`restic-ziel.sh`, `rclone-ziel.sh`) samt Tests, Sperre, Zeitplan und Ablauf des
Test-Restores. Die Aufbewahrung je Frist und den Gedanken einer Statusdatei für andere Programme hat es von Kontexts
`deploy/backup.sh` und `backup-control.sh`. Die Regel für rclone-Werte in Anführungszeichen ist dieselbe wie in Haben
(`apps/web/src/server/modules/betrieb/restic-ziel.ts`).

## Ein- und ausschalten

Ohne `RESTIC_REPOSITORY` ist das Backup **ausgeschaltet**: Nichts wird gesichert, `backup.sh`, `restore-check.sh` und
der Zeitplan enden ohne Fehler, `restore.sh` meldet, dass es nichts wiederherzustellen gibt, und die Statusdatei sagt
`"enabled": false`. Eingeschaltet wird es mit Ziel und Passwort (`RESTIC_REPOSITORY` und `RESTIC_PASSWORD` oder
`RESTIC_PASSWORD_FILE`) und einem Neustart des Containers; `BACKUP_HOST`, `BACKUP_TAG` und ein Skript `BACKUP_ABLEGEN` oder
`BACKUP_PATHS` bringt die App mit. Fehlt davon etwas, scheitert der Lauf mit Grund im Status.

## Einbinden

Die App baut ein eigenes Image auf diesem, mit ihren Programmen (etwa `pg_dump` in der Version ihres Servers) und ihren
Skripten. Vollständige Beispiele für eine SQLite- und eine PostgreSQL-App liegen unter [`beispiel/`](beispiel).

```dockerfile
FROM ghcr.io/speicherstadt/backup:0.2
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
  healthcheck: { test: ["CMD", "backup-gesund"], interval: 5m }
```

### Die Skripte der App

Das Image ruft sie direkt mit Argumenten auf, nie über eine Shell; sie laufen mit der Umgebung des Containers.
Exit-Code 0 heißt Erfolg, alles andere Fehlschlag, und die letzten Zeilen auf stderr werden die Meldung im Status.

| Variable | Aufruf | Aufgabe |
| --- | --- | --- |
| `BACKUP_ABLEGEN` | `ablegen <verzeichnis>` | Einen konsistenten Stand in das leere Verzeichnis schreiben (`VACUUM INTO`, `pg_dump`). Legt es nichts ab, scheitert das Backup. |
| `BACKUP_EINSPIELEN` | `einspielen <stand> <wurzel> [weitere]` | Den Stand aus dem Snapshot einspielen. Unter `<wurzel>` liegen die Pfade aus `BACKUP_PATHS` mit vollem Pfad (`<wurzel>/daten/…`). Muss die App dafür gestoppt sein, stellt das Skript das selbst sicher (etwa: keine offenen Verbindungen zur Datenbank). Snapshots von vor dem Umstieg fehlt `<stand>`; ihr altes Format liegt unter `<wurzel>`. Weitere Argumente von `restore.sh` kommen dahinter. |
| `BACKUP_PRUEFEN` | `pruefen <stand>` | Im Test-Restore prüfen, ob der Stand taugt (etwa in eine Wegwerf-Datenbank einspielen). Die letzte Zeile auf stdout ist die Zusammenfassung. Mit `backup-datei <pfad>` holt es einzelne Dateien aus dem Snapshot (`BACKUP_SNAPSHOT`), mit `backup-holen <pfad> <ziel>` einen ganzen Pfad nach `<ziel><pfad>`. |
| `BACKUP_MELDEN` | `melden <status.json> <backup\|restore_check>` | Optional: nach jedem Backup und Test-Restore das Ergebnis übernehmen, etwa in den eigenen Verlauf der App. Die Statusdatei enthält dann schon diesen Lauf. Seine Ausgabe steht nur im Log; scheitert oder hängt es (`BACKUP_MELDEN_TIMEOUT`), zählt der Lauf trotzdem. |

Fehlt `BACKUP_PRUEFEN`, prüft der Test-Restore nur das Repository und holt den Stand zurück. Pfade, die so, wie sie
sind, ins Backup gehen (Dateien, die nie geändert werden), stehen in `BACKUP_PATHS` statt im Stand.

## Einstellungen

| Variable | Standard | |
| --- | --- | --- |
| `RESTIC_REPOSITORY` | – | Ziel (`/backups`, `sftp:…`, `s3:…`, `rest:…`, `rclone:<abschnitt>:<pfad>`); leer heißt ausgeschaltet |
| `RESTIC_PASSWORD` / `RESTIC_PASSWORD_FILE` | – | Passwort des Repositorys |
| `BACKUP_HOST` | Pflicht | Name der Installation an jedem Snapshot; je Instanz in einem Repository ein eigener |
| `BACKUP_TAG` | Pflicht | Name der App an jedem Snapshot, etwa `haben`; aufgeräumt und aufgelistet werden alle Stände mit diesem Tag, je Host nach den Fristen. Apps im selben Repository brauchen verschiedene Tags |
| `BACKUP_PATHS` | – | Weitere Pfade, durch Leerraum getrennt; mit `?` davor wird ein fehlender Pfad übersprungen statt den Lauf abzubrechen (ob er fehlen darf, prüft dann „ablegen“; ohne „ablegen“ scheitert der Lauf, wenn alle fehlen) |
| `BACKUP_KEEP_DAILY` / `_WEEKLY` / `_MONTHLY` / `_YEARLY` | 14 / 8 / 12 / 0 | Aufbewahrung; 0 heißt diese Frist nicht. Kontext: die Standards; Haben: 14 / 0 / 24 / 11 |
| `BACKUP_TIME` | `03:15` | Uhrzeit des täglichen Backups, Zeitzone `TZ` (`Europe/Berlin`) |
| `RESTORE_CHECK_DAYS` | 7 | Abstand der Test-Restores in Tagen, 0 aus; nach einem gescheiterten folgt der nächste beim nächsten Backup |
| `RESTORE_CHECK_SUBSET` | `5%` | Anteil der Daten, den `restic check` im Test-Restore liest |
| `BACKUP_LOCK_WAIT` | 3600 | Sekunden, die ein zweiter Lauf auf den ersten wartet |
| `BACKUP_MELDEN_TIMEOUT` | 300 | Sekunden, nach denen ein hängendes `BACKUP_MELDEN` angehalten wird; 0 heißt nie |
| `BACKUP_STATE` | `/var/lib/backup` | Statusdatei, Sperre, Fehlerausgabe und während des Backups der Stand (Platz einplanen); ein Volume, damit der Status Neustarts übersteht. Der Pfad des Stands steht in jedem Snapshot, er bleibt also fest |
| `BACKUP_MAX_AGE_HOURS` | 48 | Ab diesem Alter des letzten erfolgreichen Backups meldet `backup-gesund` ungesund |
| `RCLONE_CONFIG` | `$BACKUP_STATE/rclone.conf` | Konfiguration für `rclone:`-Ziele, Modus 600 |

## Befehle

| Befehl | |
| --- | --- |
| (keiner) | Zeitplan: `backup.sh` täglich um `BACKUP_TIME`; ausgeschaltet nur der Status |
| `backup.sh` | Ein Backup jetzt; alle `RESTORE_CHECK_DAYS` Tage folgt ein Test-Restore |
| `restore-check.sh [snapshot]` | Test-Restore jetzt, ersetzt nichts |
| `restore.sh` / `restore.sh <snapshot\|latest> [weitere]` | Stände anzeigen / nach Rückfrage einspielen |
| `backup-gesund` | Healthcheck: Exit 1, wenn der letzte Lauf scheiterte oder das letzte erfolgreiche Backup älter als `BACKUP_MAX_AGE_HOURS` ist; ausgeschaltet und vor dem ersten Lauf gesund |
| `restic …` | restic direkt, etwa `restic snapshots` |

## Statusdatei

`$BACKUP_STATE/status.json`, Format 1, nach jedem Lauf ersetzt (daneben geschrieben und umbenannt). Andere Programme
(App, Steuerzentrale, Monitoring) lesen sie aus dem Volume, in TypeScript mit dem Schema aus dem Paket
[`operations`](../../packages/operations#backup-status). Die Tests der Abläufe (`test/ablauf.test.ts`) lesen jede
Statusdatei, die sie erzeugen, mit diesem Schema.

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
                        "snapshot": "a1b2c3d4", "message": "Dump eingespielt, 3 Notizen, 5% der Daten gelesen" },
  "lastRestoreCheckSuccess": "2026-12-07T03:16:02Z"
}
```

| Feld | |
| --- | --- |
| `enabled` | `false` ohne Ziel; frühere Läufe bleiben dann zur Auskunft stehen |
| `target` | Ziel ohne Zugangsdaten, `null` wenn ausgeschaltet |
| `lastRun` | Letztes Backup, auch ein gescheitertes; `sizeBytes` ist die Größe des gesicherten Stands, nicht des Repositorys |
| `lastSuccess` | Ende des letzten erfolgreichen Backups, für „veraltet“ |
| `lastRestoreCheck` | Letzter Test-Restore, auch ein gescheiterter; `null` ohne einen |
| `lastRestoreCheckSuccess` | Ende des letzten bestandenen Test-Restores; danach richtet sich der nächste |

Zeiten in UTC, Meldungen höchstens 500 Zeichen und ohne Zugangsdaten. Gegenüber Kontexts heutigem `status.json`
fehlen `state` (läuft gerade), `nextRun`, `warnGb` und `schedule`, die die Steuerung auf dem Host betreffen, und das
oberste `sizeBytes` (Größe des Repositorys); `lastRun.sizeBytes` ist hier die Größe des gesicherten Stands. `lastRun`
hat dazu Dauer und Snapshot.

## Sicherheit

- Zugangsdaten im Ziel (Nutzer und Passwort einer Adresse, Parameter einer rclone-Verbindungszeichenkette) erscheinen
  in keiner Ausgabe, keiner Fehlerdatei und keinem Status, auch Werte in Anführungszeichen: Die Ausgaben von Backup,
  Test-Restore und Zeitplan, die Fehlerausgabe von `restore.sh` und alles, was restic dort ausgibt, laufen Zeile für
  Zeile durch denselben Filter. Er erkennt auch die Form, in der rclone selbst das Ziel nennt.
- Skripte der App, Snapshot-IDs und Pfade gehen nur als Argumente weiter, nie durch eine Shell; eine Snapshot-ID von
  Hand muss `latest` oder hexadezimal sein.

## Prüfen

`bun run test` prüft Filter und Abläufe mit einem Ersatz für restic (`test/*.test.ts`). `test/image.sh` baut das Image
und beide Beispiele und spielt alles mit echtem restic und rclone durch, PostgreSQL inklusive; es braucht Docker und
läuft im Workflow „Backup-Image“ (`.github/workflows/backup-image.yml`), der das Image nach dem Merge auch veröffentlicht.
