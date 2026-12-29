# Migrationen nacheinander

Pull Requests mit Migration gehen einzeln durch, der fertigere zuerst; Pull Requests ohne Migration dürfen dazwischen.

Erst nach dem Merge des vorigen holt der nächste `main` per Merge herein und erzeugt seine Migrationen neu, kurz vor seinem eigenen Merge, nach Prüfung und grüner CI, so wie es docs des Projekts unter „Migrationen“ beschreiben (eigene erzeugte Dateien verwerfen, Metadaten auf den Stand von `main`, nie von Hand, dann neu erzeugen).

Die Rangliste nennt die Reihenfolge der Pull Requests mit Migration, der Kommentar aus Schritt 3 jedem Autor seinen Platz.
