# Prüfpunkte: Wollen wir das? & Einfachste Lösung (Schritte 1 und 3)

Teil von Skill `beitrag-pruefen`.

## Schritt 1: Wollen wir das?

Je Punkt ein Ergebnis mit Beleg:

- **Passung:** die Roadmap des Projekts lesen („Bewusst nicht“, blockiert), falls es eine gibt. Gehört es zum Zweck des Projekts, wie README und Doku ihn beschreiben, oder macht es das Projekt zu etwas anderem?
- **Issue und Board:** Gibt es ein Issue, ist es dem Autor zugewiesen, steht es im Board aus `board` in .github/werkbank.json (Spalte, Position)? Ohne Issue: Ist der Wunsch nachvollziehbar und würde der Maintainer ihn einplanen? Das ist eine Frage an die prüfende Person (bei einem Collaborator: an den Maintainer weitergeben), keine Entscheidung des Agenten. Der Fix einer Sicherheitslücke braucht kein Issue (`sicherheit-pruefen`, Schritt 5).
- **Beschlusslage:** Was ist im Issue, in den verlinkten Issues und Pull Requests und in den ADRs zuletzt beschlossen? Ein späterer Kommentar des Maintainers (oder der Person, der er das Thema übergeben hat) geht einem früheren vor; ein Vorschlag oder eine Frage des Autors ist kein Beschluss, solange der Maintainer nicht ausdrücklich zugestimmt hat. Den geltenden Stand mit Link und Zitat festhalten, dann jede Abweichung des Diffs davon auflisten, mit Stelle. Hat der Maintainer einer Variante zugestimmt (etwa „ohne Migration“) und gebaut ist eine andere (eine neue Spalte), gilt die Zustimmung nicht. Widerspricht der Diff einem Beschluss in Ansatz oder Datenmodell (etwa eine neue Spalte, wo „ohne Migration“ beschlossen ist) oder geht er über den beschlossenen Umfang hinaus, ist das ohne ausdrückliche Freigabe ein Grund zum Anhalten (Schritt 5). Was Issue und Beschlüsse offenlassen, ist kein Widerspruch, sondern kommt unter „Nutzen gegen Last“; Aufräumen nach der Pfadfinder-Regel und kleinere Abweichungen kommen nur in den Bericht.
- **Doppelt:** offene und geschlossene Pull Requests zum Thema (`gh pr list --state all --search …` oder die Suche auf GitHub), dazu `git grep` auf `origin/main` und in `docs/`: Gibt es das schon, ganz oder teilweise? Wurde es abgelehnt, mit welchem Grund?
- **Nutzen gegen Last:** Was gewinnt ein Nutzer im Alltag? Was kostet es dauerhaft: neue Einstellungen, Abhängigkeiten (Lizenz passend zum Projekt, gepflegt, Größe; Paketliste und Lockfile), neue Hosts oder Dienste, Sonderfälle, Wartung jedes Jahr? **Dauerhafte Last** (Spalte, Tabelle, Migration, Feld in einem Exportformat, Einstellung, Abhängigkeit: alles, was nach einem Release nur schwer wieder wegfällt): Die prüfende Person nennt selbst mindestens einen Weg ohne sie und belegt, warum er schlechter ist; hat der Maintainer die Last im Issue ausdrücklich beschlossen, genügt der Link. Dazu: Speichert ein offenes Issue oder ein Pull Request denselben Wert anders oder macht den Teil später überflüssig? Ein gleichwertiger Weg ohne die Last, eine zweite Quelle für denselben Wert oder etwas, das für immer bleibt und nur einen Übergang trägt, ist ein Befund.
- **Bestehende Installationen:** Was passiert beim Update mit vorhandenen Daten (Migration auf echten Beständen, Standardwerte für neue Felder)? Ändert sich Verhalten, das Nutzer kennen, oder eine Schnittstelle (API, Exporte, Dateiformate, Vorlagen), auf die sich jemand verlässt? Braucht es einen Hinweis im Release (Abschnitt `## Für das Release` in der Beschreibung)?
- **Grundsätzliche Entscheidung:** Ist eine nötig, die der Maintainer treffen sollte (ein ADR wert, falls das Projekt sie führt)?
- **Ein Thema:** Trägt der Pull Request nur seine eigenen Commits und ein Thema? Aufräumen in den berührten Dateien (Pfadfinder-Regel) ist kein zweites Thema. Sonst: Vorschlag, wie er sich teilen lässt.
- **Vollständig:** jedes Akzeptanzkriterium des Issues als Liste mit erfüllt, teilweise oder fehlt, mit Datei oder Test als Beleg. `Umgesetzt #…` nur, wenn alles erfüllt ist, sonst `Refs #…`.
- **Sicherheit und Datenschutz:** neue Angriffsfläche (Routen ohne Anmeldung, Uploads, Fremd-URLs, Webhooks), Zugriff auf fremde Daten, Geheimnisse, Logs mit personenbezogenen Daten.

## Schritt 3: Die einfachste und beste Lösung?

Die Maßstäbe stehen in docs/mitwirken.md des Projekts, „Beiträge annehmen“. Je Punkt ein Ergebnis mit Stelle im Diff:

- Je Hunk des Diffs das Akzeptanzkriterium nennen, dem er dient; was keins hat und kein Aufräumen nach der Pfadfinder-Regel ist, ist der Kandidat zum Streichen.
- Mit `git grep` im Repository nach einer Funktion, Komponente oder Tabelle für dasselbe suchen.
- Ein Umweg, den nur ein Kommentar erklärt, deutet auf einen einfacheren Weg.
- Modulgrenzen und Paketaufteilung des Projekts eingehalten (Architektur-Doku)? Keine relativen Imports quer über Paketgrenzen (`../../../../packages/…`) und keine Bundler-Magie (wie `import.meta.glob`) in Code, den auch andere Laufzeiten (CLI, Worker, Tests) laden.
- **Eine Stelle:** Muss ein künftiger Weg (neue Variante, neue Spalte) etwas von Hand mitziehen, etwa derselbe Aufruf an jeder Stelle oder eine Feldliste je neuer Spalte? Die wiederholten Stellen im Diff belegen und die gemeinsame Stelle benennen; sonst kein Befund.
- **Besserer Weg:** Unabhängig von der Länge fragen, ob ein anderer Ansatz besser wäre: vorhandenen Code oder ein Muster aus dem Repo nutzen, die Ursache beheben statt einer Stelle, an der sie sich zeigt (wo entsteht der falsche Zustand?), Randfälle (leer, null, sehr groß, gleichzeitig, Fehler der Gegenstelle) und die Bedienung (Wege, Meldungen, Tastatur, Handy) bedenken. Den besseren Weg mit Stelle benennen; nur dann Befund, sonst Vorschlag.
