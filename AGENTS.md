# Hinweise für Coding-Agenten

Bausteine: gemeinsame TypeScript-Pakete der Apps der Speicherstadt (Anmeldung, Mail, E-Rechnung, GoBD-Archiv, MCP, PDF-Vorschau, Verschlüsselung, Doku-Website, Betrieb),
je Paket ein Bun-Workspace unter `packages/`, veröffentlicht als Tarball am Release je Merge (`README.md`); dazu das
Backup-Image unter `images/backup`, veröffentlicht in der GitHub Container Registry.

Die Regeln stehen einmal, in [`docs/mitwirken.md`](docs/mitwirken.md) (Beitragen) und in dieser Datei unter
„Arbeitsweise“ (Bauen), auf Deutsch, für Menschen und Agenten. Diese Datei sagt, wo was steht und was nie passieren
darf. Vor dem Start die Abschnitte lesen, die die Änderung berühren.

## Wo was steht

| Was | Wo |
| --- | --- |
| Welche Pakete in welcher Reihenfolge in welche Apps kommen, Vorlagen, offene Fragen | `PLAN.md` |
| API und Beispiele eines Pakets | `packages/<paket>/README.md` |
| Wie ein Release entsteht | `.github/workflows/release.yml`, README unter „FAQ“; Backup-Image: `.github/workflows/backup-image.yml` |

## Skills

Die Schritte für wiederkehrende Aufgaben stehen in [`.agents/skills`](.agents/skills); jeder Agent folgt denselben
Dateien. Aus der Werkbank (gleich in allen Projekten, Änderungen dort): `beitrag` (Branch, Commits, Pull Request
als Entwurf, dann Selbstprüfung und Review), `beitrag-pruefen` (gewollt, Quellen, einfachste Lösung, Regeln),
`tdd-review` (unabhängiges Review, ein Befund braucht einen fehlschlagenden Test), `doku-pruefen` (Review des
Markdowns), `sicherheit-pruefen` (Lücken mit Angriffstest belegen, parallel zu `tdd-review` oder als Audit),
`design-pruefen` (Oberfläche gegen `DESIGN.md`, Screenshots und Barrierefreiheit prüfen), `fork-pushen`
(Push auf den Fork einer anderen Person), `prs-abarbeiten` (alle offenen Pull Requests, vom einfachsten Merge an),
`issue-schreiben`, `board-pflegen` (das Board auf GitHub), `release`, `fehler-eingrenzen` (Ursache eines Fehlers über
eine rote Prüfung finden) und `vorhaben-klaeren` (einen Plan vor dem Bauen mit der Person durchfragen),
`funde-sichten` (ob aus einem Nebenfund ein Issue wird),
`sicherheitsmeldungen` (private Meldungen über GitHub finden und beheben).
Aus diesem Projekt: `checks` (alle Prüfungen).

## Nie

- Auf `main` pushen (Ausnahme: Reparatur eines roten `main` durch oder auf Anweisung des Maintainers), Commits von
  Beitragenden umschreiben, mergen (nur Maintainer oder Collaborator mit dessen Zustimmung), eigenen Code reviewen.
- Einen Test überspringen, abschwächen oder löschen, um grün zu werden; einen übersprungenen Test als bestanden melden.
- Issues und Pull Requests ohne Auftrag anlegen oder kommentieren.
- Eine Abhängigkeit hinzufügen, ohne zuerst eigenen Code zu versuchen und den Grund je Paket unter
  „## Neue Abhängigkeiten“ im Pull Request zu nennen.
- Prozesse der Nutzerin oder des Nutzers stoppen; `sudo` umgehen.
- Eine App in ein Paket holen: keine Namen, Tabellen, Umgebungsvariablen oder Pfade einer App. Was je App anders ist,
  kommt als Parameter.
- Ein Framework ins Paket holen: `Request`, `Headers` und Funktionen, kein Hono, TanStack oder Better Auth als Import.
  Ausnahme: `docs` baut Astro-Websites und setzt auf Starlight.
- Einen Schutz ohne Test mit dem Angriff, gegen den er schützt („Angriff: …“).
- Ein Paket für Code, den nur eine App braucht; Werkzeuge wie Lint-Regeln und Skills gehören in die Werkbank.
- Einen `file:`-Pfad auf ein Paket in einer App auf `main` bringen.

## Bei jeder Änderung

- Jede berührte Datei sauberer hinterlassen, ohne das Verhalten zu ändern, und unter „Aufgeräumt“ nennen.
- Tests für das, was sich ändert; ein Bugfix beginnt mit einem fehlschlagenden Test.
- Das README des Pakets im selben Pull Request, kurz und für Menschen; den Stand in `PLAN.md` nachtragen.
- Bricht eine Änderung bestehende Nutzung, steigt die Nebenversion in der `package.json` des Pakets (beim Backup-Image in
  `images/backup/VERSION`).
- Issues mit `Umgesetzt #…` oder `Refs #…`, nie `Closes`/`Fixes`.
- Prüfungen grün vor jedem Push (Skill `checks`), übersprungene Tests nennen; danach die CI prüfen.
- Die Beschreibung des Pull Requests wird die Squash-Nachricht und der Text des Releases: bei jedem Push nachziehen,
  der etwas daran ändert.
- Vor dem Merge ein unabhängiges Review durch einen eigenen Agenten: `tdd-review` für Code, `doku-pruefen` für Markdown,
  `sicherheit-pruefen` dazu, wenn der Code Eingänge, Rechte, Geheimnisse, neue Abhängigkeiten oder Workflows berührt.

## Arbeitsweise

- Deutsch für Commits, Pull Requests und die Doku des Repos. Pakete sind englisch (Name, Exporte, Kommentare,
  Meldungen, README), weil auch englische Projekte sie einbinden. Ausnahme: `gobd-kern` bleibt deutsch. Noch deutsch
  sind das Backup-Image (etwa `BACKUP_ABLEGEN`) und in `docs` README, Kommentare und Meldungen. Im Backup-Image nichts
  nebenbei umbenennen, das bricht die Apps.
- Funktional, keine Klassen; eine Datei über ~400 Zeilen und eine Funktion über ~80 werden geteilt.
- Fremde, nicht committete Änderungen gehören jemand anderem (oft einem anderen Agenten): beim eigenen Umfang bleiben.
- Quellen nennen, wo sie ein Detail entscheiden (Norm, RFC, Referenzimplementierung); GitHub-Quellen flach in ein
  temporäres Verzeichnis klonen.
- TypeScript für Bun und Bundler wie Vite; Tests mit Vitest neben dem Code, Lint und Format mit Biome.
