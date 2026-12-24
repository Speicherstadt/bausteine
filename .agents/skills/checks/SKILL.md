---
name: checks
description: "Prüfungen der Bausteine ausführen (Biome, Typen, Vitest, SQL- und S3-Tests von gobd-kern gegen PostgreSQL und Garage). Vor jedem Push, im Review und wenn Bun, die Testdatenbank oder TEST_S3_URL fehlt."
---

# Prüfungen

Vor jedem Push grün, danach die CI prüfen (`.github/workflows/ci.yml`, Job `pruefen`).

Voraussetzung: Bun in der Version aus `package.json` (`packageManager`).

```sh
bun install --frozen-lockfile
bun run lint             # Biome, Warnungen sind Fehler; bun run format schreibt die Formatierung
bun run typecheck        # tsc in jedem Paket und in images/backup
bun run test             # Vitest über alle Pakete
bun audit                # bekannte Lücken in den Abhängigkeiten
```

**Backup-Image (`images/backup`):** Die Tests darin brauchen `bash`, `jq` und `flock`. Ist das Image berührt, dazu mit
Docker `images/backup/test/image.sh` (echtes restic, beide Beispiele; der Workflow „Backup-Image“ führt es auch aus).

Ein Paket allein: `bun run --cwd packages/<paket> typecheck` und `bun --bun vitest run packages/<paket>`, wie der
Release-Workflow.

**SQL-Tests von `gobd-kern`:** Ohne `TEST_DATABASE_URL` werden sie übersprungen; das gehört dann in die
Beschreibung des Pull Requests. Mit Docker oder Podman:

```sh
podman run -d --rm --name bausteine-pg -e POSTGRES_USER=test -e POSTGRES_PASSWORD=test -e POSTGRES_DB=test -p 55432:5432 postgres:19
podman exec bausteine-pg localedef --no-archive -i ja_JP -c -f UTF-8 ja_JP.UTF-8
TEST_DATABASE_URL=postgres://test:test@localhost:55432/test bun run test
podman stop bausteine-pg
```

Einen anderen Port als eine laufende Datenbank nehmen; laufende Container und Prozesse nicht stoppen.

**S3-Tests von `gobd-kern` (`objektspeicher`):** Ohne `TEST_S3_URL` werden sie übersprungen, wie die SQL-Tests.
`scripts/garage-test.sh` startet Garage, nur mit Docker (nicht Podman), legt Zugang und Buckets an und gibt die Variable aus; mit eigenem
Namen und Port, damit es keinen laufenden Container trifft:

```sh
export $(GARAGE_NAME=bausteine-garage-$$ GARAGE_PORT=39000 bash scripts/garage-test.sh)
bun --bun vitest run packages/gobd-kern/src/objektspeicher
docker rm -f bausteine-garage-$$
```

**Ändert sich ein Paket für eine App,** die App mit `bun add file:../bausteine/packages/<paket>` dagegen prüfen,
den `file:`-Pfad aber nie committen.

Die Regeln am Pull Request selbst (Titel, `Umgesetzt`/`Refs`, neue Abhängigkeiten, lange Funktionen) prüft vor dem
Push die Werkbank, siehe Skill `beitrag`. Was übersprungen wurde, gehört mit Grund in die Beschreibung des Pull
Requests, nie als bestanden.
