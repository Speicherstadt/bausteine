# Plan: Pakete herauslösen

Grundlage: Bestandsaufnahme vom 04.12.2026 über alle Repos der Speicherstadt (ergänzt am 05.12.2026). Die Vorlage ist
die App, deren Umsetzung am weitesten ist. Das ist nicht immer Haben. „(prüfen)“ heißt: aus der Bestandsaufnahme, im
Code noch nicht nachgesehen.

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
| 1 | `auth-security` | Client-IP hinter vertrauten Proxys, CSRF, API-Tokens, Einrichtungscode; offen: optionaler Helfer für private Standard-Proxys und Überschreiben des Client-IP-Headers (`withClientIp`); `createOriginCheck` soll Nicht-HTTP(S)-Origins (z. B. `tauri://localhost`, deren `URL.origin` `"null"` ist) wie `mcp` exakt behandeln | haben (CSRF, Code, Tokens), belegt (Client-IP) | im Paket | haben (Speicherstadt/haben#2574), kontext (Speicherstadt/kontext#392), schreibzeug (Speicherstadt/schreibzeug#133), belegt (Speicherstadt/belegt#92), soll (Speicherstadt/soll#162), kennwort (Speicherstadt/kennwort#208), steuerzentrale (Speicherstadt/steuerzentrale#122) | entech-erp |
| 2 | `auth-baseline` | better-auth mit Mindestwerten: Rate-Regeln, IP aus `auth-security`, Passwort 12–128, `update-user` gesperrt, keine Tokens der Anbieter, Konto aus `[issuer, sub]` | haben, belegt | im Paket | haben (Speicherstadt/haben#2574), kontext (Speicherstadt/kontext#393), schreibzeug (Speicherstadt/schreibzeug#134), belegt (Speicherstadt/belegt#93), soll (Speicherstadt/soll#163), kennwort (Speicherstadt/kennwort#209), steuerzentrale (Speicherstadt/steuerzentrale#123) | entech-erp (haben-at über haben) |
| 3 | `mail` | SMTP mit TLS-Pflicht, IMAP, RFC 2047, Base64; offen: `errorText` auch an `\r\n` trennen (lässt aktuell `\r` stehen); später ggf. DNS-Pinning für nutzerkonfigurierte Server (aus `webhooks`/`kontext`) und OAuth2/XOAUTH2, sobald eine zweite App es neben `belegt` braucht | belegt (TLS-Pflicht), haben (IMAP-Eingang) | im Paket | haben (Speicherstadt/haben#2574), kontext (Speicherstadt/kontext#394), belegt (Speicherstadt/belegt#95), abgeholt (Speicherstadt/abgeholt#108), soll (Speicherstadt/soll#164), steuerzentrale (Speicherstadt/steuerzentrale#124, nur `encoding`) | – |
| 4 | `operations` (Betrieb) | Im Paket: Health mit Prüfungen je Zeitlimit (lebt/bereit), SQLite-Stand per `VACUUM INTO` (Funktion und Befehl), Statusdatei des Backup-Images (Format 1) mit Schema. Offen: Migrations-Runner, Logger mit Schwärzen, TLS-Prüfung `X25519MLKEM768` (#13); ggf. statische SPA-Auslieferung ohne Framework (Path-Traversal-Schutz, `immutable`/`no-cache`); Wunschdatei für die Steuerung des Backup-Images aus der Oberfläche | soll (Runner mit Schutz der Fremdschlüssel, URL-Logger), haben und kennwort (Health), kennwort (`VACUUM INTO`, JSON-Logger mit Feld-Schwärzen, `static-files.ts`), haben (`console`-Logger), schreibzeug/soll (`web.ts`) | teils im Paket | – | kontext zuerst (`/healthz` fest „ok“, Stand per `VACUUM INTO` im Shell-Skript, eigene Statusdatei), dann kennwort und die übrigen SQLite-Apps; steuerzentrale (Runner ohne Schutz der Fremdschlüssel); Vertrag zum Manifest der Steuerzentrale |
| 5 | `webhooks` | Signatur mit Zeitstempel, SSRF-sicherer `fetch` mit DNS-Pinning und IPv6-Prüfung (einzeln nutzbar, auch für nicht-Webhook-Ziele), Wiederholen | steuerzentrale (Stripe-Muster, `oeffentlich.ts`), kontext (`internet-host.ts`, `private-address.ts`) | offen | – | belegt zuerst (HMAC ohne Zeitstempel, prüft keine internen Ziele), dann abgeholt; SSRF-Pinning auch für kontext (`server/smime/net.ts` löst noch ohne Pinning auf) |
| 6 | `einvoice` | EN 16931: Modell und Ausgabe in CII und UBL, Bezugsrechnungen (BG-3, in CII nur die erste), Zahlungsempfänger (BG-10) und Referenzen BT-11 bis BT-19, ZUGFeRD einbetten, eingehende lesen (mit den Referenzen BT-11 bis BT-19; ohne Node-Built-ins, läuft auch im Browser, lehnt `<!DOCTYPE>` ab), zum Anzeigen vollständig mit BT-/BG-Nummern und Anhängen lesen (`read-document`) | haben (`packages/erechnung`, mit Historie übernommen) | im Paket | haben (Speicherstadt/haben#2574), schreibzeug (Speicherstadt/schreibzeug#136, Lesen + PDF-Extraktion), belegt (Speicherstadt/belegt#96) | entech-erp (noch Release von Haben, 0.1.0) |
| 7 | `gobd-kern` | Dateispeicher und Objektspeicher (S3, Speicherstadt/haben#765), beide wahlweise verschlüsselt (Speicherstadt/haben#3434, 0.6), Prüfwert, Beschreibungsstandard, SQL-Vorlage (Siegel über Dokumente mit Formatversion, #37; später gelesene Felder und Sperre für Migrationen in beide Richtungen, 0.5), Sperren, Verfahrensdoku; später Hash-Kette für SQLite inkl. kanonischem JSON, RFC 3161 aus belegt (erneuerbar, #14) | haben (`packages/gobd-kern`, mit Historie übernommen), belegt (RFC 3161), soll (`audit/hash.ts`), kennwort (`audit/store.ts`); S3: belegt (`server/speicher/s3.ts`, mit `aws4fetch` und Sperre je Objekt, die dem Objektspeicher für einen Umstieg fehlt), steuerzentrale (`packages/manifest/src/s3/sigv4.ts`) | im Paket | haben (Speicherstadt/haben#2534), belegt (Speicherstadt/belegt#97) | entech-erp (0.3.0); soll (Kopie von `pruefwert.ts`), kennwort (Audit-Kette); Siegel über Dokumente: haben (Speicherstadt/haben#2780), belegt und entech-erp (Vorlage bis 0.3) über `umstellungSql`; Objektspeicher: haben (Speicherstadt/haben#765); Verschlüsselung im Dateisystem: haben (Speicherstadt/haben#3434); offen: steht entech-erp schon auf Vorlage 0.4 (`db/migrations/0049_siegel_dokumente.sql`), fehlt der Weg auf 0.5 |
| 8 | `mcp` | Endpunkt auf dem SDK v2 (2026-07-28 und 2025-11-25 bis 2024-10-07 ohne Sitzung), Origin exakt, JSON statt Stream, Werkzeuge ohne interne Fehlermeldungen. Optionaler Einstieg `@speicherstadt/mcp/oauth` für Registrierung, PKCE und Token-Rotation (#67). Offen: `subscriptions/listen` direkt im Baustein ablehnen (`createMcpHandler` öffnet sonst trotz `responseMode: "json"` persistente SSE-Streams mit globalem 1024-Limit) | SDK v2 statt eigener Kerne (Speicherstadt/bausteine#16); haben (Test gegen den SDK-Client), soll (2026-07-28) | im Paket | haben (Speicherstadt/haben#2575), kontext (Speicherstadt/kontext#395), schreibzeug (Speicherstadt/schreibzeug#135), belegt (Speicherstadt/belegt#94), abgeholt (Speicherstadt/abgeholt#109), soll (Speicherstadt/soll#165) | OAuth zuerst in haben (Speicherstadt/haben#1067), haben-at über den Abgleich mit haben. Stellwerk ist Rust |
| 9 | `secrets` (im Plan zuerst `geheim`) | Symmetrische Verschlüsselung von Geheimnissen in der DB (AES-256-GCM mit Version, AAD aus Zweck/Spalte, Schlüssel-ID für Rotation, Start-Prüfwert) und von Dateien (eigener Schlüssel je Datei über HKDF); abgeleitete Schlüssel je Zweck; Schlüsseldatei mit Modus `0600` | steuerzentrale (`modules/geheim/verschluesseln.ts`, `db/schluessel.ts`), abgeholt/schreibzeug (Dateischlüssel) | im Paket | – | haben, belegt, kontext, abgeholt zuerst (alle ohne AAD und Rotation), dann soll (AAD ohne Rotation) und steuerzentrale |
| 10 | `zip` | Sicheres ZIP-Lesen und -Schreiben nach PKWARE APPNOTE: Schutz vor Zip-Bomb (Einträge, Byte-Budget, Kompressionsverhältnis), Zip-Slip, doppelten Namen, CRC-32; ohne Verschlüsselung (ZIP64 für `schreibzeug` und `belegt`/Paperless prüfen) | kennwort (`packages/core/src/import/zip.ts`, Lesen ohne Abhängigkeit), kontext (`src/lib/zip.ts`, Stored-Writer), schreibzeug/soll (Chunk-Budget) | offen | – | kennwort, schreibzeug, soll, belegt, haben, kontext |
| 11 | `webpush` | Web Push nach RFC 8030, `aes128gcm`-Verschlüsselung (RFC 8291/8188), VAPID (RFC 8292) und strikte Push-Host-Allowlist gegen SSRF (inkl. Port- und Userinfo-Prüfung) | soll (`erinnerungen/webpush.ts`), kontext (`push/webpush.ts`), kennwort (`notifications/push.ts`, Host-Prüfung) | offen | – | kontext zuerst (erlaubt ganz `googleapis.com`, prüft Port/Userinfo nicht), dann soll und kennwort |
| 12 | `http-sicherheit` | Sicherheits-Header und CSP auf reinem `Headers`/`Response`: App- und API-CSP, `Permissions-Policy`, `X-Frame-Options`, `Cache-Control: private, no-store`, Download-Härtung (`sandbox`, `nosniff`, MIME-Whitelist) | kennwort (`packages/core/src/headers/security-headers.ts`), haben (`server/security-headers.ts`), kontext (`server/headers.ts`, `hardenDownload`) | offen | – | kennwort, haben, kontext, schreibzeug |
| 13 | `csv` | RFC-4180-Leser mit Zeichensatz- (UTF-16/UTF-8/Windows-1252) und Trennzeichen-Erkennung; Excel-DE-Schreiber (UTF-8-BOM, Semikolon, CRLF) mit OWASP-Schutz gegen CSV-Formula-Injection | kennwort/soll/kontext (Lesen), haben/soll (Schreiben mit Formelschutz, negative Zahlen ausgenommen) | offen | – | haben, soll, kennwort, kontext, schreibzeug |
| 14 | `pdf` | Fremde PDFs mit MuPDF (WebAssembly) in einem eigenen Prozess mit Zeit- und Speichergrenze lesen. Der Prozess übernimmt nur `PATH` und wird nach einem gescheiterten Auftrag ersetzt. PDF-Fehler über Modulkopien hinweg erkennen (#88), Aufträge einzeln abbrechen (#76), Seiten ohne Vermessung zählen (#82), Seitenbilder automatisch oder als PNG mit exakter Breite, langer Kante oder Auflösung erzeugen (#77), Wörter mit Position je Textblock zu Zeilen und Spalten gruppieren (#78, #83), Tabellenzeilen am gemeinsamen Kopf ausrichten, wahlweise nach Überlappung der ganzen Zelle (#85, #90), zentrierte Anschriften auch bei breitem Briefkopf oder kleiner gesetzter Tabelle zusammenhalten und bei gleichen Abständen eine zweite Lesart anbieten (#86, #89, #92), schräge Zeilen in Originalschreibweise getrennt auslesen (Speicherstadt/haben#3309) und im Dokument mit Kästen je Zeile suchen. Für den Browser ohne Framework gibt es die Textebene (markieren, kopieren, Wort unter dem Klick), Markierungen, Zoomgesten, Rechnung der Ansicht (Zoomstufen, ganze Seite, Drehen, aktuelle Seite, Sprung, Stelle beim Zoomen) und ein ganzer Viewer mit Zustand nach außen (`subscribe`) und Drucken (`print()`) und einer eigenen Ebene der App je Seite; die Leiste aus `toolbar` oder `createToolbar(items)` in der Reihenfolge der App (Seite, Zoom, Ganze Seite, Drehen, Suche, Drucken, Download, Abstand, eigene Elemente), über den Seiten oder wo die App sie hinstellt, schmal unter 30rem eigener Breite als eine Zeile (Suche hinter einer Lupe, Blättern ohne Pfeile, ohne „Ganze Seite“, was nicht passt hinter „Mehr“ auch bei Größenänderungen eigener Knöpfe), gestaltet über CSS-Variablen für Farben, Abstände und Knopfgröße | haben (Render-Prozess mit Zeitgrenze und hartem Abbruch, Speicherstadt/haben#2155), belegt (Seitenbilder aus poppler in Kindprozessen) | im Paket | – | haben zuerst (Belegvorschau statt `iframe`, Speicherstadt/haben#2155; danach poppler ablösen, Speicherstadt/haben#659), dann belegt (poppler und `iframe`), kontext (`pdfjs-dist` im Browser), abgeholt (`iframe` in `src/ui/pages/Invoices.tsx`) |
| 15 | `docs` | Doku-Website aus `docs/` auf Astro Starlight: Aussehen, Markdown, Sprachen, Bilder, Suchmaschinen, Prüfung der gebauten Seiten. Unterpfad, Dateien aus `docs/`, Weiterleitungen, kurze Adressen, `llms.txt`, Python-Markdown und GitHub-Schreibweisen, „Doku“ im Kopf, Hinweise für Suchmaschinen, umgezogene Abschnitte, Handbücher ohne Adresse und Repository | kontext (`website/`) | im Paket | – | kontext, haben, dann die übrigen mit Zensical (abgeholt, belegt; prüfen) |

„Eingebaut“ heißt: die App nimmt das Paket aus bausteine. 6 und 7 stammen vom Stand von Haben `main` am 05.12.2026 (`63291b0a`). Haben hat beide Pakete und ihre Releases gelöscht; Änderungen daran kommen nur noch hier. Die alten Releases von Haben bleiben stehen, bis entech-erp umgestellt ist.

### Backup-Image

Das gemeinsame Backup ([#41](https://github.com/Speicherstadt/bausteine/issues/41)) ist kein TypeScript-Paket, sondern
ein Container-Image. Entscheidung des Maintainers (07.12.2026): Es lebt hier unter
[`images/backup`](images/backup), nicht in einem eigenen Repository. Es erscheint nach jedem Merge, der es ändert,
als `ghcr.io/speicherstadt/backup` für amd64 und arm64 (`.github/workflows/backup-image.yml`).

| Inhalt | Vorlage | Stand | Eingebaut | Noch einbauen |
|---|---|---|---|---|
| restic und rclone, Zeitplan, Sperre, Aufbewahrung je Frist, Statusdatei (Format 1, Schema in `operations`), Test-Restore, Healthcheck; die App liefert „Stand ablegen“, „Stand einspielen“, „Stand prüfen“ und optional „Ergebnis melden“; `BACKUP_TAG` ist Pflicht (0.2) | haben (`deploy/backup`, Stand `6778bfa`), kontext (Fristen, Statusdatei) | im Image | haben (Speicherstadt/haben#2630) | belegt (gleiches Muster wie haben, Prüfung mit Bun), kontext (Host-Skripte mit systemd); steuerzentrale ruft dieselben drei Skripte der App |

Offen für das Backup-Image:

- Vor dem Umstieg von Kontext: Steuerung aus der Oberfläche (an/aus, Uhrzeit, „jetzt sichern“) als Wunschdatei im
  Volume, die das Image mit geprüften Werten liest und die App über `operations` (#40) schreibt; ein Lauf gegen S3 (Garage, wie
  `scripts/garage-test.sh`) im Image-Test.
- Belege in S3 (Speicherstadt/haben#765): Dann gibt es kein Verzeichnis der Belege zu sichern; die Sicherung des
  Buckets bleibt beim Dienst (Versionierung, Replikation in einen zweiten Bucket; Object Lock schützt die Stände vor dem
  Löschen), der Test-Restore prüft eine Stichprobe im Bucket, verschlüsselt mit dem Schlüssel des Speichers.
- Ein Kern in TypeScript statt der Shell-Skripte erst, wenn die Steuerzentrale ihn als Bibliothek braucht.

## Erst entscheiden, dann bauen

| Paket | Offene Frage | Vorlage | Für |
|---|---|---|---|
| `geld` | Erst, wenn eine zweite App es braucht; bis dahin kopiert entech-erp den Helfer (Speicherstadt/entech-erp#4) | haben (`packages/core/src/money.ts`) | entech-erp, dann wer Beträge hat (prüfen) |
| `oidc-kontext` | Erst wenn SSO über Kontext kommt (`steuerzentrale/docs/plan.md:228`) | – | alle Apps |
| `solid-ui` | Zwei APIs zusammenführen; Solid 2 ist noch RC | kennwort | steuerzentrale, soll, abgeholt |
| `pq-schutz` (Speicherstadt/bausteine#5) | Erst, wenn eine zweite App Ende-zu-Ende oder mit öffentlichem Schlüssel verschlüsselt; die übrigen verschlüsseln symmetrisch (AES-256), das ist schon quantensicher (Einordnung im Issue). Offen dafür: TLS mit `X25519MLKEM768` je App (`operations`), erneuerbare Zeitstempel in `gobd-kern` | kennwort (`packages/crypto`, Stand `e6e0af06`: X-Wing = X25519 + ML-KEM-768); Labels `kennwort/…` als Parameter herauslösen, Format beibehalten | – (kennwort hat es schon) |
| `der` | Eigenes Mini-Paket für X.690-DER-Codierung/-Decodierung oder Teil von `gobd-kern`, sobald RFC 3161 dort einzieht? | belegt (`zeitstempel/der.ts`), kontext (`smime/der.ts`), steuerzentrale (`agent/beitritt/der.ts`) | belegt, kontext, steuerzentrale |

## Nicht hier

- Werkzeuge (Lint-Regeln, checks): verteilt die Werkbank. Die Doku-Website ist ein Paket (`docs`): Sie wird eingebunden und nicht in die Repos kopiert.
- Login-Oberfläche, Rollen, DB-Schema, React-UI, DATEV, OCR: zu verschieden.
- Design-Tokens: nur mit Umbenennen, `--accent` bedeutet je Repo etwas anderes.
- Rust-Repos (fixpunkt, stellwerk) und verzweigt; abgeholt hat keine Anmeldung.
- Zu klein oder zu app-spezifisch: TOTP (höchstens Helfer in `auth-security`), QR-SVG auf `uqr`, In-Memory-SSE-Hubs (eigenes Rechtemodell je App), PST-Import (`belegt`: `pst-extractor` → `.eml`, `kontext`: `readpst`-CLI → `.eml`/`.vcf`/`.ics`), XML-Helfer (ELSTER, DAV, KeePass, OOXML zu verschieden).

## Vor dem Teilen klären

- Lizenz: fixpunkt steht auf `UNLICENSED`, entech-erp hat keine LICENSE, beide nutzen AGPL-Code.
- soll will „erst eigener Code, kein gemeinsames Paket“; kennwort und steuerzentrale führen `allowed-dependencies.json`.
