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

| # | Paket | Inhalt | Vorlage | Stand | Eingebaut | Noch einbauen |
|---|---|---|---|---|---|---|
| 1 | `auth-sicherheit` | Client-IP hinter vertrauten Proxys, CSRF, API-Tokens, Einrichtungscode | haben (CSRF, Code, Tokens), belegt (Client-IP) | im Paket | haben (Speicherstadt/haben#2530) | belegt, soll, schreibzeug, kennwort, steuerzentrale, kontext, entech-erp |
| 2 | `auth-grundlage` | better-auth mit Mindestwerten: Rate-Regeln, IP aus `auth-sicherheit`, Passwort 12–128, `update-user` gesperrt, keine Tokens der Anbieter, Konto aus `[issuer, sub]` | haben, belegt | im Paket | haben (Speicherstadt/haben#2534) | soll zuerst (kein Rate-Limit, kein 2FA), dann die übrigen 7 mit better-auth |
| 3 | `mail` | SMTP mit TLS-Pflicht, IMAP, RFC 2047, Base64 | belegt (TLS-Pflicht), haben (IMAP-Eingang) | im Paket | haben (Speicherstadt/haben#2534) | soll zuerst (kein TLS erzwungen), dann belegt (IMAP ohne STARTTLS-Pflicht), steuerzentrale (eigener Client, nur `kodierung`) |
| 4 | `betrieb` | Health mit DB-Ping, Migrations-Runner, Backup (`VACUUM INTO`), Logger mit Schwärzen | soll (Runner mit Schutz der Fremdschlüssel), haben und kennwort (Health), Logger (prüfen, welche 3 Repos) | offen | – | steuerzentrale zuerst (Runner ohne Schutz der Fremdschlüssel), dann alle TS-Apps; Vertrag zum Manifest der Steuerzentrale |
| 5 | `webhooks` | Signatur mit Zeitstempel, Schutz vor Zielen im eigenen Netz, Wiederholen | steuerzentrale (Stripe-Muster) | offen | – | belegt zuerst (HMAC ohne Zeitstempel, prüft keine internen Ziele), dann abgeholt |
| 6 | `erechnung` | EN 16931: Modell, CII, UBL, ZUGFeRD einbetten, eingehende lesen | haben (`packages/erechnung`, mit Historie übernommen) | im Paket | haben (Speicherstadt/haben#2534) | entech-erp (noch Release von Haben, 0.1.0); schreibzeug (alte Kopie), belegt (liest selbst) |
| 7 | `gobd-kern` | Dateispeicher, Prüfwert, Beschreibungsstandard, SQL-Vorlage, Sperren, Verfahrensdoku; später Hash-Kette für SQLite, RFC 3161 aus belegt | haben (`packages/gobd-kern`, mit Historie übernommen), belegt (RFC 3161) | im Paket | haben (Speicherstadt/haben#2534) | belegt (noch Release von Haben, 0.2.1), entech-erp (0.3.0); soll (Kopie) |
| 8 | `mcp` | Endpunkt auf dem SDK v2 (2026-07-28 und 2025-11-25 bis 2024-10-07 ohne Sitzung), Origin exakt, JSON statt Stream, Werkzeuge ohne interne Fehlermeldungen | SDK v2 statt eigener Kerne (Speicherstadt/bausteine#16); haben (Test gegen den SDK-Client), soll (2026-07-28) | im Paket | – | belegt zuerst (nur bis 2025-06-18, kein Origin), dann haben und haben-at, soll (eigene Kerne), abgeholt, kontext, schreibzeug (SDK v1, `elicitInput` geht in 2026-07-28 über MRTR); stellwerk ist Rust |

„Eingebaut“ heißt: die App nimmt das Paket aus bausteine. 6 und 7 stammen vom Stand von Haben `main` am 05.12.2026 (`63291b0a`). Haben hat beide Pakete und ihre Releases gelöscht; Änderungen daran kommen nur noch hier. Die alten Releases von Haben bleiben stehen, bis belegt und entech-erp umgestellt sind.

## Erst entscheiden, dann bauen

| Paket | Offene Frage | Vorlage | Für |
|---|---|---|---|
| `geld` | Erst, wenn eine zweite App es braucht; bis dahin kopiert entech-erp den Helfer (Speicherstadt/entech-erp#4) | haben (`packages/core/src/money.ts`) | entech-erp, dann wer Beträge hat (prüfen) |
| `oidc-kontext` | Erst wenn SSO über Kontext kommt (`steuerzentrale/docs/plan.md:228`) | – | alle Apps |
| `solid-ui` | Zwei APIs zusammenführen; Solid 2 ist noch RC | kennwort | steuerzentrale, soll, abgeholt |
| `pq-schutz` (Speicherstadt/bausteine#5) | Erst, wenn eine zweite App Ende-zu-Ende oder mit öffentlichem Schlüssel verschlüsselt; die übrigen verschlüsseln symmetrisch (AES-256), das ist schon quantensicher (Einordnung im Issue). Offen dafür: TLS mit `X25519MLKEM768` je App (`betrieb`), erneuerbare Zeitstempel in `gobd-kern` | kennwort (`packages/crypto`, Stand `e6e0af06`: X-Wing = X25519 + ML-KEM-768); Labels `kennwort/…` als Parameter herauslösen, Format beibehalten | – (kennwort hat es schon) |

## Nicht hier

- Werkzeuge (Doku-Plugins, Lint-Regeln, checks): verteilt die Werkbank.
- Login-Oberfläche, Rollen, DB-Schema, React-UI, DATEV, OCR: zu verschieden.
- Design-Tokens: nur mit Umbenennen, `--accent` bedeutet je Repo etwas anderes.
- Rust-Repos (fixpunkt, stellwerk) und verzweigt; abgeholt hat keine Anmeldung.

## Vor dem Teilen klären

- Lizenz: fixpunkt steht auf `UNLICENSED`, entech-erp hat keine LICENSE, beide nutzen AGPL-Code.
- soll will „erst eigener Code, kein gemeinsames Paket“; kennwort und steuerzentrale führen `allowed-dependencies.json`.
