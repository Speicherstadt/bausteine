# Notes for Claude

Gemeinsame Pakete der Apps der Speicherstadt, veröffentlicht als Tarball am Release je Merge (`README.md`).

- Ein Paket kennt keine App: keine Namen, Tabellen, Umgebungsvariablen oder Pfade einer App. Was je App anders ist, kommt als Parameter.
- Unabhängig vom Framework: `Request`, `Headers` und Funktionen, kein Hono, TanStack oder better-auth im Paket.
- Funktional, keine Klassen. Deutsch für Namen, Kommentare, Doku, Commits und Pull Requests.
- Jede Sicherheitsfunktion hat Tests mit dem Angriff, gegen den sie schützt („Angriff: …“).
- Keine neue Abhängigkeit, ohne eigenen Code versucht zu haben; den Grund nennt der Pull Request.
- Bricht eine Änderung bestehende Nutzung, steigt die Nebenversion in der `package.json` des Pakets.
- Vor jedem Push: `bun run lint && bun run typecheck && bun run test`.
- Welche Pakete in welcher Reihenfolge in welche Apps kommen, steht in `PLAN.md`; den Stand dort nachtragen.
