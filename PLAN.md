# Plan: Pakete herauslösen

Grundlage: Bestandsaufnahme vom 04.12.2026 über alle Repos der Speicherstadt. Die Vorlage ist die App, deren Umsetzung
am weitesten ist. Das ist nicht immer Haben. „(prüfen)“ heißt: aus der Bestandsaufnahme, im Code noch nicht nachgesehen.

## Vorgehen je Paket

1. Die Vorlage und die anderen Umsetzungen lesen und das Beste zusammenführen, ohne Bezug auf eine App.
2. Tests mitnehmen, bei Sicherheitsbausteinen mit dem Angriff („Angriff: …“).
3. Mergen, dann erscheint das Release von selbst.
4. Die Apps nacheinander umstellen, je ein Pull Request nach den Regeln der App. Vorbild ist der Pull Request in Haben zu `auth-sicherheit`.
5. Den Stand unten nachtragen.

## Reihenfolge

Nach Nutzen: welche Sicherheitslücke ein Paket schließt und in wie vielen Apps. Eine bekannte Lücke wird im Paket behoben und kommt mit dem Umstellen in die App, nicht vorher als eigener Fix in der App. Die App mit der Lücke wird zuerst umgestellt.

| # | Paket | Inhalt | Vorlage | Umstellen in | Stand |
|---|---|---|---|---|---|
| 1 | `auth-sicherheit` | Client-IP hinter vertrauten Proxys, CSRF, API-Tokens, Einrichtungscode | haben (CSRF, Code, Tokens), belegt (Client-IP) | haben, belegt, soll, schreibzeug, kennwort, steuerzentrale, kontext, entech-erp | im Paket; haben in Arbeit |
| 2 | `auth-grundlage` | better-auth mit Mindestwerten: Rate-Regeln, IP aus `auth-sicherheit`, Passwort 12–128, `update-user` gesperrt, keine Tokens der Anbieter, Konto aus `[issuer, sub]` | haben, belegt | alle 9 mit better-auth; soll zuerst (kein Rate-Limit, kein 2FA) | im Paket |
| 3 | `mail` | SMTP mit TLS-Pflicht, IMAP, RFC 2047, Base64 | belegt (TLS-Pflicht), haben (IMAP-Eingang) | soll zuerst (kein TLS erzwungen), dann belegt (IMAP ohne STARTTLS-Pflicht), haben, steuerzentrale (eigener Client, nur `kodierung`) | im Paket |
| 4 | `betrieb` | Health mit DB-Ping, Migrations-Runner, Backup (`VACUUM INTO`), Logger mit Schwärzen | soll (Runner mit Schutz der Fremdschlüssel), haben und kennwort (Health), Logger (prüfen, welche 3 Repos) | steuerzentrale zuerst (Runner ohne Schutz der Fremdschlüssel), dann alle TS-Apps; Vertrag zum Manifest der Steuerzentrale | offen |
| 5 | `webhooks` | Signatur mit Zeitstempel, Schutz vor Zielen im eigenen Netz, Wiederholen | steuerzentrale (Stripe-Muster) | belegt zuerst (HMAC ohne Zeitstempel, prüft keine internen Ziele), dann abgeholt | offen |
| 6 | `erechnung` | Umzug mit Historie aus haben | haben (`packages/erechnung`) | haben, entech-erp (0.1.0), schreibzeug (alte Kopie), belegt (liest selbst) | später |
| 7 | `gobd-kern` | Umzug mit Historie; dazu Hash-Kette für SQLite, RFC 3161 | haben (`packages/gobd-kern`), belegt (RFC 3161) | haben, belegt (0.2.1), entech-erp (0.3.0), soll (Kopie) | später |

6 und 7 erst, wenn Haben sie nicht mehr meist zusammen mit der App ändert.

## Erst entscheiden, dann bauen

| Paket | Offene Frage | Vorlage | Für |
|---|---|---|---|
| `mcp` | Offizielles SDK oder eigener Kern? Protokollversionen 2025-06-18 bis 2026-07-28 | haben, belegt, soll, stellwerk (eigene) | alle mit MCP |
| `geld` | Erst, wenn eine zweite App es braucht; bis dahin kopiert entech-erp den Helfer (Speicherstadt/entech-erp#4) | haben (`packages/core/src/money.ts`) | entech-erp, dann wer Beträge hat (prüfen) |
| `oidc-kontext` | Erst wenn SSO über Kontext kommt (`steuerzentrale/docs/plan.md:228`) | – | alle Apps |
| `solid-ui` | Zwei APIs zusammenführen; Solid 2 ist noch RC | kennwort | steuerzentrale, soll, abgeholt |

## Nicht hier

- Werkzeuge (Doku-Plugins, Lint-Regeln, checks): verteilt die Werkbank.
- Login-Oberfläche, Rollen, DB-Schema, React-UI, DATEV, OCR: zu verschieden.
- Design-Tokens: nur mit Umbenennen, `--accent` bedeutet je Repo etwas anderes.
- Rust-Repos (fixpunkt, stellwerk) und verzweigt; abgeholt hat keine Anmeldung.

## Vor dem Teilen klären

- Lizenz: fixpunkt steht auf `UNLICENSED`, entech-erp hat keine LICENSE, beide nutzen AGPL-Code.
- soll will „erst eigener Code, kein gemeinsames Paket“; kennwort und steuerzentrale führen `allowed-dependencies.json`.
