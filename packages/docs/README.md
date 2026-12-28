# @speicherstadt/docs

Die Doku-Website eines Projekts auf [Astro Starlight](https://starlight.astro.build/), gebaut aus dem Markdown in
`docs/`. Alle Projekte bekommen dasselbe Aussehen und dieselben Funktionen; ein Projekt gibt nur an, was es eigen hat:
Name, Farbe, Menü, Fußleiste und Texte.

**Was drin ist**

- **Aussehen:** Kopf mit Repository, Version, Sternen und Forks, Hell/Dunkel, Sprache, Suche, Fußleiste, breites Layout, Startseite in Bildern (`showcase-…`)
- **Markdown mit Zusätzen von Python-Markdown:** `{ #anker .klasse }`, Kästen (`!!! note`, `tip`, `warning`, `danger`; andere brechen den Build ab), `??? question`, `<div markdown>`, dazu Links auf `seite.md` und Mermaid; eine Tabelle ohne Kopf, deren Zeilen mit einem Link beginnen, wird zu Karten
- **Bilder:** PNG als WebP in passenden Breiten, ein Klick öffnet die Galerie der Seite
- **Sprachen:** die erste ohne Präfix, jede weitere unter `/de/`; nicht übersetzte Seiten zeigen den Text der ersten Sprache
- **Suchmaschinen:** Titel, Vorschaubild, `canonical`, `hreflang`, Sitemap, schema.org
- **Prüfung der gebauten Seiten:** kaputte Links und Anker, Übersetzungen mit anderen Ankern als das Original, fremde Schriften und CDNs

Schriften und Mermaid kommen aus npm und von der eigenen Adresse. Nach Sternen und Forks fragt nur der Build bei GitHub;
ohne Antwort fehlen die Zahlen. `GITHUB_TOKEN` in der Umgebung hebt das Limit für Anfragen an.

## Einrichten

Eine vollständige kleine Website steht in [`example/`](example). Gebaut wird mit Bun, im Ordner `website/` neben `docs/`:

```bash
bun add astro @astrojs/starlight
```

Dazu dieses Paket über die URL des [aktuellen Releases](https://github.com/Speicherstadt/bausteine/releases).

`website/src/nav.ts`: Datei ohne `.md`, dann ihr Name in jeder Sprache. Er ist auch der Titel der Seite. Kürzel gehen ohne
Region: `pt`, nicht `pt-BR`.

```ts
import { type Nav, titles as titlesOf } from "@speicherstadt/docs";

export const languages = { en: "English", de: "Deutsch" };

export const nav: Nav = [
  ["index", "Start", "Start"],
  { label: ["Operations", "Betrieb"], collapsed: true, items: [["installation", "Installation", "Installation"]] },
];

export const titles = titlesOf(nav, Object.keys(languages));
```

`website/astro.config.ts`:

```ts
import { docsConfig } from "@speicherstadt/docs";
import { defineConfig } from "astro/config";
import { languages, nav } from "./src/nav.ts";

export default defineConfig(
  docsConfig({
    site: "https://example.org",
    title: "Beispiel",
    description: "Ein Satz für Suchmaschinen",
    languages,
    accent: { light: "#1f6f5c", dark: "#4fb894" }, // als Text lesbar: 4,5:1 auf Weiß und auf Schwarz
    repo: "https://github.com/example/beispiel",
    nav,
    previewImage: "screenshots/uebersicht.png", // Vorschau geteilter Links
  }),
);
```

`website/src/content.config.ts`:

```ts
import { defineCollection } from "astro:content";
import { docsLoader, pageSchema } from "@speicherstadt/docs/content";
import { titles } from "./nav.ts";

export const collections = {
  docs: defineCollection({ loader: docsLoader({ titles, pattern: ["*.md", "de/*.md"] }), schema: pageSchema }),
};
```

Jede Seite braucht im Front Matter eine `description:`. `title:`, `og_title:`, `image:` und `hide: [toc]` gehen dazu.
Je weiterer Sprache gibt es mindestens eine
übersetzte Startseite (`docs/de/index.md`). In `website/public/` gehören `favicon.svg`, ein Verweis auf
`docs/screenshots` und `robots.txt` mit der Zeile `Sitemap: https://example.org/sitemap.xml`.

Gebaut wird mit `bun --bun astro build --force`, zum Schreiben startet `bun --bun astro dev` die Vorschau.

## Weitere Angaben

| Angabe | Wofür |
|---|---|
| `version` | steht im Kopf neben dem Repository |
| `footer` | Satz unter dem Logo, Spalten mit Links, Rechtliches; jeder Text einmal oder je Sprache |
| `icons` | Symbole der Karten: Seite → SVG, etwa aus `lucide-static` |
| `pictures` | welche Bilder in `docs/` als WebP kommen, sonst alle PNG in `docs/screenshots/`; auch sie brauchen einen Verweis in `website/public/` |
| `previewImage` | Vorschaubild geteilter Links, wo die Seite kein eigenes hat |
| `structuredData` | schema.org-Angaben der Startseite je Sprache |
| `starlight` | alles Weitere für Starlight: `logo`, `favicon`, `social`, eigene Bausteine; `social` ersetzt den Link auf `repo` im Kopf |

`createRoutes({ site, languages })` rechnet die Adressen je Sprache aus, etwa für die Fußleiste:
`routes.inEveryLanguage("installation")`. `redirect()` aus `@speicherstadt/docs/redirect` baut die Weiterleitung einer
umgezogenen Seite.

## Gebaute Seiten prüfen

Als Skript nach dem Build; es endet mit 1, wenn etwas nicht stimmt. Jede Seite braucht dafür ein Vorschaubild
(`previewImage` oder `image:`).

```ts
import { runCheck } from "@speicherstadt/docs/check";

await runCheck("dist", {
  site: "https://example.org",
  languages: ["en", "de"],
  // Nach Bedarf:
  picturesPerLanguage: true, // übersetzte Seiten zeigen nur Bilder aus docs/screenshots/de/
  everywhere: ["/impressum/"], // muss auf jeder Seite stehen, etwa aus `footer`
  later: ["/demo/"], // kommt erst nach dem Build dazu
  required: [["index.html", "application/ld+json"]], // muss in dieser Datei stehen, hier aus `structuredData`
});
```

Das Datum unter jeder Seite kommt aus dem letzten Commit ihrer Datei. Die CI braucht deshalb die ganze Historie
(`fetch-depth: 0`).
