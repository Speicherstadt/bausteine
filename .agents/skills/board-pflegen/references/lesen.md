# Auswertung nach dem Lesen (Schritt 1)

Teil von Skill `board-pflegen`. Aus `board.json` und `issues.json` ermitteln:

- offene Issues ohne Karte (weiter mit Schritt 2); wieder geöffnete können eine archivierte Karte haben, dann zurückholen statt neu anlegen (`references/umsetzen.md`, „Archivieren“);
- offene Issues, die eine Karte, aber noch keinen Kommentar des Maintainers zur Einordnung haben: Der Workflow „Board“ legt Karten selbst an, wenn ein Pull Request mit `Refs` oder `Umgesetzt` kommt (`jq '.[]|select([.comments[].author.login]|index("<maintainer>")|not)' issues.json`, Bots ausgenommen). Kommentar wie in Schritt 5, bei gemergtem Pull Request mit der Vorlage „Erledigt“ und Hinweis aufs nächste Release;
- Karten ohne Aufwand oder Bereich: Felder nachtragen;
- offene Issues ohne Typ-Label (die Typen aus `references/board.md`), auch solche, die schon eine Karte haben;
- **offene Gespräche:** offene Issues, deren letzter Kommentar nicht vom Maintainer und nicht von einem Bot stammt (`jq '.[]|select((.comments|length)>0 and (.comments|last|.author.login)!="<maintainer>")' issues.json`). Jedes lesen und einordnen: **Übernahme** (jemand will die Karte bauen und ist nicht zugewiesen; meist hat der Workflow „Übernehmen“ dann mit Begründung abgelehnt, oder die Person hat ohne `/übernehmen` geschrieben: dann auf den Befehl hinweisen oder nach OK von Hand zuweisen), **Frage an den Maintainer**, **neue Angaben** (Anwendungsfall, Beispieldatei, Rückmeldung zu einem Release) oder **keine Antwort nötig** (Dank, Notiz eines Collaborators, Verweis auf ein anderes Issue);
- Karten in „In Arbeit“ ohne offenen PR und ohne Kommentar seit 14 Tagen (`gh issue view <n> --json comments,updatedAt`, `gh pr list --search "<n> in:body"`);
- geschlossene Issues, deren Karte nicht in „Erledigt“ steht;
- Karten in „Im nächsten Release“, deren PR kein `Umgesetzt #…` hat: die schließt das Release nicht;
- **offene Teile:** Karten in „In Arbeit“, deren Pull Requests alle gemergt sind, nur mit `Refs`, und für die kein offener Pull Request mehr da ist (`gh pr list --state all --search "<n> in:body"`). Meist fehlte beim letzten Teil das `Umgesetzt`, und das Release schließt das Issue nie. Akzeptanzkriterien des Issues gegen die gemergten Pull Requests halten (Abschnitte „Offen“ oder „Nicht dabei“ in ihren Beschreibungen): ist alles da, mit der Vorlage „Erledigt“ schließen (Release, in dem der letzte Teil kam); bleibt ein klar abgegrenzter Rest, ihn als Folge-Issue anlegen (Schritt 5) und das Issue dann schließen; sonst bleibt die Karte, und der Zugewiesene bekommt eine kurze Frage nach dem Stand;
- Entwürfe, für die es inzwischen ein Issue gibt;
- **Sammel-Issue** (Label `sammlung`, Skill `funde-sichten`): neue Kommentare mit Funden in die Checkliste des Textes übernehmen, Punkte mit gemergtem PR abhaken und verlinken; ein Punkt, der sich als ernst herausstellt, wird als Folge-Issue vorgeschlagen.
