<div align="center">

<h1>Bausteine</h1>

**Einmal gut gebaut, in jeder App eingebunden.**

Gemeinsame Pakete der Apps der [Speicherstadt](https://speicherstadt.org): Anmeldung, Mailversand, E-Rechnung,
GoBD-Archiv, MCP, PDF-Vorschau, Doku-Website und Betrieb. Was eine App gut gelöst hat, bekommen die anderen, und ein Fix kommt mit dem
Umstellen in jede App.

[![CI](https://github.com/Speicherstadt/bausteine/actions/workflows/ci.yml/badge.svg)](https://github.com/Speicherstadt/bausteine/actions/workflows/ci.yml)
[![Releases](https://img.shields.io/badge/Releases-je%20Paket-3a9a83?logo=github)](https://github.com/Speicherstadt/bausteine/releases)
[![Lizenz: AGPL-3.0](https://img.shields.io/badge/Lizenz-AGPL--3.0-blue)](LICENSE)

[Warum?](#warum-bausteine) •
[Pakete](#pakete) •
[Einbinden](#einbinden) •
[FAQ](#faq) •
[Plan](PLAN.md) •
[Entwicklung](#entwicklung)

<sub>English: shared TypeScript packages of the Speicherstadt apps (authentication hardening, mail, EN 16931 e-invoicing, GoBD-compliant archiving, MCP endpoint, PDF preview, operations), released as tarballs on this repository's releases.</sub>

</div>

> [!NOTE]
> **Im Aufbau:** Die ersten Pakete sind fertig und bereits in Haben eingebunden. Welche App wann umgestellt wird, steht
> in [PLAN.md](PLAN.md).

## Warum Bausteine?

**Eine Sicherheitslücke soll einmal behoben werden, nicht in neun Apps.**

Die Apps der Speicherstadt sind unabhängig voneinander entstanden. Viele lösen dieselben Aufgaben: die Client-Adresse
hinter einem Proxy bestimmen, Mails nur mit TLS verschicken, E-Rechnungen schreiben. Jede hat dafür ihre eigene
Fassung, mal gründlicher, mal mit Lücke. Hier entsteht aus der besten Fassung ein Paket, und die Apps steigen nach und
nach darauf um.

**Für wen?** Wer an einer App der Speicherstadt baut und Code braucht, den es woanders schon gibt. Die Pakete sind
TypeScript für Bun und Bundler wie Vite.

- **Das Beste aus allen Apps:** Jedes Paket führt die Umsetzungen zusammen, nicht nur die aus Haben
- **Mit Tests, bei Sicherheit mit dem Angriff:** Jeder Schutz hat einen Test, der ohne ihn rot wird
- **Kein npm:** Die Pakete hängen als Datei an den Releases, `bun.lock` hält den Hash fest
- **Ein Paket erst bei zwei Apps:** Was nur eine App braucht, bleibt in der App

## Pakete

| Paket | Inhalt |
|---|---|
| 🛡️ [`auth-security`](packages/auth-security) | Client-Adresse hinter vertrauten Proxys, Schutz vor Anfragen fremder Seiten (CSRF), API-Tokens, Einrichtungscode |
| 🔐 [`auth-baseline`](packages/auth-baseline) | Mindestwerte für Better Auth: Rate-Limits, Passwortlänge, gesperrte Kontopfade, keine Tokens der Anbieter, OIDC-Konto aus Issuer und `sub` |
| 📚 [`docs`](packages/docs) | Doku-Website aus dem Markdown in `docs/` (Astro Starlight): gemeinsames Aussehen, Sprachen, Bilder mit Galerie, Suchmaschinen, Prüfung der gebauten Seiten |
| ✉️ [`mail`](packages/mail) | SMTP und IMAP mit TLS-Pflicht, SMTP-Zugang aus einer URL, gezieltes Löschen per IMAP, RFC 2047 und Base64 |
| 🧾 [`einvoice`](packages/einvoice) | E-Rechnung nach EN 16931: XRechnung und Factur-X als CII, UBL, ZUGFeRD im PDF einbetten, eingehende E-Rechnungen lesen |
| 🗄️ [`gobd-kern`](packages/gobd-kern) | Unveränderbare Aufbewahrung nach GoBD: Datei- und Objektspeicher (S3) unter SHA-256, Hash-Kette, Siegel und Sperren in Postgres, Beschreibungsstandard, Verfahrensdoku |
| 🤖 [`mcp`](packages/mcp) | MCP-Endpunkt für KI-Assistenten auf dem offiziellen SDK: Protokoll 2026-07-28 und älter ohne Sitzung, Origin exakt geprüft, keine internen Fehlermeldungen an das Modell |
| 🩺 [`operations`](packages/operations) | Health mit echten Prüfungen und Zeitlimit, konsistenter Stand einer SQLite-Datenbank per `VACUUM INTO`, Statusdatei des Backup-Images mit Schema |
| 📄 [`pdf`](packages/pdf) | Fremde PDFs anzeigen, ohne sie im Prozess der App zu lesen: Seitenbilder und Wörter mit Position aus einem Arbeitsprozess mit Zeit- und Speichergrenze (MuPDF als WebAssembly), Suche, im Browser ein Viewer mit Leiste (Seite, Zoom, Drehen, Suche, Download, Drucken) und seine Teile einzeln: Textebene zum Markieren und Kopieren, Markierungen, Zoomgesten, Rechnung der Ansicht |
| 🔑 [`secrets`](packages/secrets) | Geheimnisse in Datenbankspalten und Dateien verschlüsseln (AES-256-GCM): an einen Zweck gebunden, Schlüsselwechsel über die Schlüssel-ID, eigener Schlüssel je Datei, Prüfwert beim Start, Schlüsseldatei mit Modus `0600` |

Dazu kommt ein Container-Image: [`images/backup`](images/backup) sichert jede App mit restic, mit Zeitplan,
Aufbewahrung, Statusdatei und Test-Restore; die App liefert nur drei Skripte.

Als Nächstes geplant: der Rest von `operations` (Migrationen, Logger mit Schwärzen, TLS-Prüfung) und `webhooks`
(Signatur mit Zeitstempel, Schutz vor Zielen im eigenen Netz). Reihenfolge, Vorlagen und offene Fragen: [PLAN.md](PLAN.md).

## Wann ein Paket, wann in der App

Ein gemeinsames Paket spart doppelte Arbeit, kostet aber auch: Jede Änderung braucht zwei Pull Requests, erst hier,
dann in der App mit der neuen Version.

| Gehört hierher | Bleibt in der App |
|---|---|
| Mindestens zwei Apps brauchen denselben Code | Nur eine App braucht ihn |
| Er ändert sich selten zusammen mit einer App | Er wird oft mit der App zusammen geändert |
| Sicherheit, Formate und Normen (TLS, CSRF, EN 16931, GoBD) | Oberfläche, Rollen, Datenbankschema, DATEV, OCR |

Werkzeuge wie Lint-Regeln und `checks` gehören nicht hierher, die verteilt die
[Werkbank](https://github.com/Speicherstadt/werkbank). Mehr unter „Nicht hier“ in [PLAN.md](PLAN.md#nicht-hier).

## Einbinden

Jedes Paket hat eigene Releases. Die URL der aktuellen Version steht unter
[Releases](https://github.com/Speicherstadt/bausteine/releases), etwa:

```bash
bun add https://github.com/Speicherstadt/bausteine/releases/download/auth-security-v0.2.1/auth-security.tgz
```

`bun.lock` hält den Hash der Datei fest, ein späteres Release ändert also nichts an deiner App, bis du die URL
umstellst. Die Pakete enthalten TypeScript-Quellen und werden von Bun oder vom Bundler der App übersetzt.

**Ein Paket zusammen mit einer App ändern:** dieses Repo neben die App klonen und das Paket von dort einbinden.

```bash
bun add file:../bausteine/packages/auth-security
```

Zuerst den Pull Request hier mergen, dann in der App die URL des neuen Releases eintragen.

> [!IMPORTANT]
> Ein `file:`-Pfad gehört nie auf `main` einer App. Die CI der App kennt den Nachbarordner nicht.

## FAQ

<details>
<summary><b>Warum nicht auf npm?</b></summary>

Die Pakete gibt es nur für die Apps der Speicherstadt, und Releases auf GitHub brauchen kein Konto und kein Token
bei einem weiteren Dienst. Die Datei hängt am Release, `bun.lock` prüft ihren Hash.
</details>

<details>
<summary><b>Wie entsteht die Version?</b></summary>

Jeder Merge auf `main` veröffentlicht die geänderten Pakete (`.github/workflows/release.yml`). Haupt- und
Nebenversion kommen aus der `package.json` des Pakets, die dritte Stelle ist die Laufnummer des Workflows.
Bricht eine Änderung bestehende Nutzung, erhöht sie die Nebenversion (`0.1.0` → `0.2.0`).
</details>

<details>
<summary><b>Was passiert mit einer Lücke, die in einer App bekannt ist?</b></summary>

Sie wird im Paket behoben und kommt mit dem Umstellen in die App, nicht vorher als eigener Fix in der App. Die App
mit der Lücke wird deshalb zuerst umgestellt. So steht der Schutz an einer Stelle und hat einen Test.
</details>

<details>
<summary><b>Bekommen die Apps Updates von selbst?</b></summary>

Nach jedem Release öffnet oder aktualisiert `.github/workflows/release.yml` (`scripts/verteilen.ts`) automatisch einen
Pull Request in jeder App aus `abnehmer.json`, die das Paket nutzt — per `bun add` inklusive `bun.lock`. Die CI der App
prüft den Pull Request, gemergt wird von Hand.
</details>

<details>
<summary><b>Werden die Bausteine mit KI entwickelt?</b></summary>

Ja, mit Coding-Agenten, nach denselben Regeln wie die Apps: Tests zu jeder Änderung, bei Sicherheit mit dem Angriff,
Review durch frische Agenten, gemergt von einem Menschen. Wie das abläuft:
[Agentic Engineering bei Haben](https://haben.app/agentic-engineering.html).
</details>

## Dokumentation

Jedes Paket hat ein eigenes README mit API und Beispielen, verlinkt in der Tabelle unter [Pakete](#pakete). Stand,
Reihenfolge und Entscheidungen stehen in [PLAN.md](PLAN.md).

## Entwicklung

[![TypeScript](https://img.shields.io/badge/TypeScript-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Bun](https://img.shields.io/badge/Bun-000000?logo=bun&logoColor=white)](https://bun.sh)
[![Vitest](https://img.shields.io/badge/Vitest-6e9f18?logo=vitest&logoColor=white)](https://vitest.dev)
[![Biome](https://img.shields.io/badge/Biome-60a5fa?logo=biome&logoColor=white)](https://biomejs.dev)

Voraussetzungen: Bun in der Version aus `packageManager` in `package.json`, für die SQL-Tests von `gobd-kern`
PostgreSQL (`TEST_DATABASE_URL`), für die S3-Tests Docker (`scripts/garage-test.sh` gibt `TEST_S3_URL` aus); ohne die
Variablen werden diese Tests übersprungen.

```bash
bun install
bun run lint && bun run typecheck && bun run test
```

Jedes Paket liegt unter `packages/` als eigener Workspace mit `package.json`, Quellen in `src/` und Tests daneben.

## Mitwirken

Ein neues Paket oder eine Änderung gern als Issue oder Pull Request, nach den Regeln der
[Werkbank](https://github.com/Speicherstadt/werkbank): Aufgaben stehen im
[Board](https://github.com/orgs/Speicherstadt/projects/14), übernommen wird mit `/übernehmen` im Issue, jeder Pull
Request wird von „PR-Regeln“ geprüft. Wie ein Beitrag abläuft, steht in [docs/mitwirken.md](docs/mitwirken.md), die
Regeln für Agenten in [AGENTS.md](AGENTS.md) und die Schritte in den Skills unter `.agents/skills/`. Vor einem neuen
Paket in [PLAN.md](PLAN.md) nachsehen, ob es schon geplant ist und welche Vorlage gilt.

---

<div align="center">

Die Apps, die diese Bausteine nutzen: **[speicherstadt.org](https://speicherstadt.org)**

<sub>Lizenz: <a href="LICENSE">AGPL-3.0</a> · © Tristan Teufel und Mitwirkende</sub>

</div>
