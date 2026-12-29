# Audit mit sicherheit-pruefen

Für eine Prüfung des ganzen Projekts oder eines Bereichs statt eines Pull Requests. Ziel ist ein Bericht mit belegten
Lücken, keine Liste aller denkbaren Schwächen.

## 1. Ziel und Grenzen klären

- Mit der Person festhalten: welches Projekt oder welcher Bereich, auf welchem Stand (Commit), was ausdrücklich
  nicht (fremde Dienste, Infrastruktur außerhalb des Repos).
- Getestet wird nur gegen die eigene Testumgebung, nie gegen produktive oder fremde Systeme.

## 2. Karte der Angriffsfläche

Einmal für das ganze Ziel, bevor gesucht wird, kurz als Liste:

- **Eingänge:** Routen und Endpunkte, Formulare, Uploads, Webhooks, Importe, geplante Aufgaben, Kommandozeile,
  Workflows mit Triggern von außen, Stellen, an denen ein Sprachmodell fremden Text liest.
- **Rollen und Mandanten:** wer was darf und wo das im Code entschieden wird (Middleware, Hilfsfunktion je Route).
- **Werte:** Geheimnisse, personenbezogene Daten, Geld und Buchungen, Schreibrechte auf Repo und Server.
- **Schutz an zentraler Stelle:** Was alle Wege schon abdeckt, braucht man nur einmal zu prüfen; danach zählen die
  Wege, die daran vorbeigehen.

## 3. Aufteilen und parallel prüfen

- Die Karte in Teile schneiden, die sich unabhängig prüfen lassen, je Teil eine Vertrauensgrenze: etwa Anmeldung und
  Sitzung; Rechte und Mandanten; Eingänge mit Dateien, SQL, Shell und HTML; Fachlogik und Gleichzeitigkeit; Workflows,
  Container und Abhängigkeiten; KI-Funktionen.
- Reihenfolge nach Schaden: zuerst, was ohne Anmeldung erreichbar ist, dann was Mandanten trennt, dann der Rest.
- Stehen Subagenten zur Verfügung, je Teil einen, parallel und mit eigener Testumgebung. Jeder bekommt Karte, Teil,
  die Abschnitte der [Checkliste](checkliste.md), die ihn betreffen, und die Schritte 1 bis 4 aus SKILL.md, aber
  keine Vermutungen der anderen.
- Ohne Subagenten die Teile nacheinander, jeden abschließen, bevor der nächste beginnt.

## 4. Zusammenführen

- Gleiche Muster aus mehreren Teilen zu einem Befund mit allen Stellen zusammenfassen.
- Jeder Befund behält seinen roten Angriffstest oder ist als **ohne Test belegt** gekennzeichnet; Verdachte ohne
  Beleg kommen nur unter „Nicht belegt“.
- Die Angriffstests bleiben auf einem lokalen Branch; welche Lücke danach öffentlich und welche privat behoben wird,
  steht in SKILL.md, Schritt 5.

## 5. Bericht

An die Person, nicht öffentlich, solange Lücken offen sind:

1. Ziel, Stand, was geprüft wurde und was bewusst nicht.
2. Karte der Angriffsfläche in Kurzform.
3. Befunde nach Schwere (kritisch, hoch, mittel): Titel, Stellen, Angriffsweg in zwei Sätzen, Testname, Vorschlag
   für den Fix an der Ursache.
4. Nicht belegt: je ein Satz.
5. Vorschlag, wie die Behebung geschnitten wird (ein Pull Request je Ursache, schwere Lücken in einem
   öffentlichen Repo über ein Security Advisory), und konkrete Fragen an die Person.

Issues, Advisories und Pull Requests erst nach ihrer Freigabe.
