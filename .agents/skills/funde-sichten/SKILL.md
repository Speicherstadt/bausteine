---
name: "funde-sichten"
description: "Funde, die beim Bauen oder Prüfen in einem Projekt der Speicherstadt nebenbei auffallen, sichten: mitnehmen, verwerfen, eigenes Issue oder Sammel-Issue. Vor jedem neuen Issue oder Mini-PR zu einem Nebenfund und am Ende eines Reviews mit Funden außerhalb des PR."
---

# Funde sichten

Wer baut oder prüft, findet nebenbei fast immer etwas: einen wackeligen Test, eine veraltete Doku-Stelle, einen Randfall. Wird aus jedem Fund ein eigenes Issue, landet beim Maintainer ein Berg, von dem vieles nicht stimmt, schon bekannt ist oder niemanden stört. Dieser Skill entscheidet, *ob* aus einem Fund etwas wird; *wie* ein Issue aussieht, sagt `issue-schreiben`. Liegt `projekt.md` daneben, zusätzlich lesen.

Sicherheitsfunde gehören nicht hierher: Sie laufen nach `sicherheit-pruefen`, Schritt 5 (schwere privat, andere als Pull Request mit Fix), nie in ein öffentliches Issue.

## Die Fragen

Jeden Fund der Reihe nach durchgehen; die erste Frage, die entscheidet, beendet die Sichtung.

| Frage | Antwort → was passiert |
| --- | --- |
| 1. Fällt er unter die Pfadfinder-Regel des laufenden PR? | ja → mitnehmen, unter `## Aufgeräumt` nennen |
| 2. Ist er echt, auf dem aktuellen `main` belegt? | nein → verwerfen |
| 3. Gibt es ihn schon (Issue, PR, Board, „Bewusst nicht“)? | ja → verwerfen, Link merken |
| 4. Ist die Folge ernst, trifft er viele oder ist die Behebung eigene Arbeit mit eigenen Tests? | ja → eigenes Issue |
| 5. Merkt es jemand, der das Projekt benutzt oder daran baut? | ja → Sammel-Issue; nein → verwerfen |

Zu den Fragen:

1. Die Pfadfinder-Regel steht in docs/mitwirken.md des Projekts: nur in den berührten Dateien, ohne Verhalten zu ändern. Alles darüber hinaus gehört nicht in den PR, auch wenn es klein ist; ein Bugfix beginnt mit eigenem Test und eigenem PR.
2. und 3. wie `issue-schreiben`, Schritte 2 und 3; das Sammel-Issue (unten) gehört zu den Stellen, die durchsucht werden. Ein Fund, der sich nicht belegen lässt, wird nicht als Vermutung weitergereicht.
4. **Ernst** heißt: Daten, Belege oder Beträge gehen verloren oder werden falsch, ein Ablauf bricht ab, eine Zusage an Nutzer stimmt nicht mehr. Das gilt auch für einen seltenen Randfall, den heute niemand bemerkt; deshalb kommt diese Frage vor Frage 5.
5. Was weder Nutzer noch Mitwirkende je bemerken (Stil, Geschmack, eine Umbenennung ohne Gewinn), wird verworfen.

## Sammel-Issue für Kleinigkeiten

Je Projekt höchstens ein offenes Issue „Kleinigkeiten aus Bau und Prüfung“ mit dem Label `sammlung`: `gh issue list --repo <owner>/<repo> --label sammlung --state open`. Im Text steht eine Checkliste, je Punkt ein Satz und ein Permalink auf die Stelle. Es kommt nicht ins Board (`board-pflegen`).

- **Eintragen** als Kommentar im Sammel-Issue, je Fund eine Zeile `- [ ] <Satz> (<Permalink>)`, nicht durch Bearbeiten des Textes: Mehrere Sessions zugleich überschreiben sich sonst. `board-pflegen` übernimmt die Kommentare in die Checkliste.
- **Gibt es noch keins** (oder das Label fehlt), wird beides vorgeschlagen und nur auf Anweisung angelegt. Bis dahin stehen die Funde im Bericht.
- **Erledigen:** Ein PR, der einen Punkt mitnimmt, nennt das Sammel-Issue nur als `#<n>`, nie mit `Refs` oder `Umgesetzt`: Das Board würde es sonst nach „In Arbeit“ ziehen und das Release schließen. Der Punkt wird abgehakt und mit dem PR verlinkt.

## Ergebnis

Nichts verschwindet stillschweigend. Am Ende der Arbeit eine Liste an die Person, im Abschlussbericht des aufrufenden Skills oder in der PR-Beschreibung:

```
## Funde
- Mitgenommen: <Fund> (Aufgeräumt)
- Eigenes Issue, Vorschlag: <Titel> – <warum ernst>
- Sammel-Issue, Vorschlag: <Satz> (<Permalink>)
- Verworfen: <Fund> – <Grund oder Link auf das bestehende Issue>
```

Auf GitHub geschrieben wird erst auf Anweisung der Person: eigene Issues nach `issue-schreiben`, Einträge im Sammel-Issue, ein Hinweis in einem bestehenden Issue. Hat der Agent selbst schon mehrere offene Issues ohne Antwort des Maintainers, schlägt er Neues fürs Sammel-Issue vor statt als eigenes Issue, außer es ist ernst.

Bei vielen Funden auf einmal dürfen Subagenten die Belege für die Fragen 2 und 3 zusammentragen; die Sichtung entscheidet der Agent, der die Arbeit verantwortet.
