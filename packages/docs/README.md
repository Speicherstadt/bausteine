# @speicherstadt/docs

Die Doku-Website eines Projekts auf [Astro Starlight](https://starlight.astro.build/), gebaut aus dem Markdown in
`docs/`. Alle Projekte bekommen dasselbe Aussehen und dieselben Funktionen; ein Projekt gibt nur an, was es eigen hat:
Name, Farbe, Menü, Fußleiste und Texte.

**Was drin ist**

- **Aussehen:** Kopf mit „Doku“, Repository, Version, Sternen und Forks, Hell/Dunkel, Sprache, Suche, Fußleiste, breites Layout, Startseite in Bildern (`showcase-…`)
- **Markdown wie in MkDocs und auf GitHub:** die Quellen bleiben, wie sie sind ([Markdown](#markdown))
- **Bilder:** PNG als WebP in passenden Breiten, ein Klick öffnet die Galerie der Seite
- **Sprachen:** die erste ohne Präfix, jede weitere unter `/de/`; nicht übersetzte Seiten zeigen den Text der ersten Sprache. Wer die Startseite öffnet, landet in der Sprache des Browsers; eine Wahl im Sprachmenü geht immer vor
- **Suchmaschinen:** Titel, Vorschaubild (auch für X), `canonical`, `hreflang`, Sitemap mit Änderungsdatum, schema.org (`BreadcrumbList` auf Seiten in einer Gruppe des Menüs)
- **Prüfung der gebauten Seiten:** kaputte Links und Anker, Übersetzungen mit anderen Ankern als das Original, fremde Schriften und CDNs; Hinweise für Suchmaschinen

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
    files: ["screenshots/**/*.png"], // was aus docs/ unter derselben Adresse ausgeliefert wird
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

Jede Seite braucht im Front Matter eine `description:`. Je weiterer Sprache gibt es mindestens eine übersetzte
Startseite (`docs/de/index.md`). In `website/public/` gehört `favicon.svg`; `robots.txt` mit der Adresse der Sitemap
erzeugt das Paket, wenn keine eigene da ist. Bilder und andere Dateien aus `docs/` nennt `files`; ein Verweis in
`website/public/` geht weiterhin.

Gebaut wird mit `bun --bun astro build --force`, zum Schreiben startet `bun --bun astro dev` die Vorschau. Wer `website/`
typprüft, braucht dazu `@types/bun` und `typescript` und in der `tsconfig.json` unter `compilerOptions` die Zeile
`"types": ["bun"]`: Die Quellen des Pakets nutzen die Typen von Bun.

## Internes Handbuch

Ohne öffentliche Adresse steht statt `site: "https://…"` nur der Unterpfad, unter dem eine App die Seiten ausliefert
(`site: "/doku"`), an der Wurzel nichts. Dann tragen alle Seiten `noindex`; `canonical`, `hreflang`, Sitemap,
`robots.txt`, Vorschaubild und schema.org entfallen. `runCheck` bekommt dieselbe Angabe (`site: "/doku"`).

Ohne `repo` gibt es keinen Link zu GitHub, keine Sterne, kein „Seite bearbeiten“ und beim Bauen keine Anfrage dorthin.

Ein Name über 16 Zeichen steht am Handy in zwei Zeilen, getrennt nur zwischen Wörtern. Was auch so nicht passt, etwa ein sehr
langes einzelnes Wort, endet mit „…“.

## Weitere Angaben

| Angabe | Wofür |
|---|---|
| `accent.button` | `true`: der Hauptknopf (`.md-button--primary`) trägt die Akzentfarbe statt Schwarz oder Weiß; `light` und `dark` dann als `#rrggbb` |
| `version` | steht im Kopf neben dem Repository |
| `docsLink` | wohin „Doku“ (sonst „Docs“) im Kopf führt: Datei ohne `.md`; `false` ohne Link. Vorgabe: die erste Seite im Menü nach der Startseite. Passt er am Handy nicht neben den Namen, steht er oben im Menü |
| `footer` | Satz unter dem Logo, Spalten mit Links, Rechtliches; jeder Text einmal oder je Sprache |
| `icons` | Symbole der Karten: Seite → SVG, etwa aus `lucide-static` |
| `files` | was aus `docs/` unter derselben Adresse ausgeliefert wird: `["*.png", "assets/**", "robots.txt"]`; versteckte Dateien nie, auch nicht über einen Verweis |
| `pictures` | welche Bilder in `docs/` als WebP kommen, ein Muster oder mehrere (`["*.png", "screenshots/**/*.png"]`), sonst alle PNG in `docs/screenshots/`; ausliefern muss sie `files` oder `website/public/` |
| `docsDir` | der Ordner der Quellen neben `website/`, sonst `docs`; derselbe gehört an `docsLoader({ …, docsDir })` |
| `movedAnchors` | umgezogene Abschnitte, etwa beim Teilen einer langen Seite: `{ mail: { filter: "regeln", urlaub: "regeln#abwesenheit" } }` schickt `mail.html#filter` auf `regeln.html#filter` und `#urlaub` auf `regeln.html#abwesenheit`, in jeder Sprache; `runCheck` prüft, dass das Ziel da ist und der alte Anker weg |
| `shortLinks` | `true`: `/api/` führt auf `api.html` |
| `llms` | `true` oder `{ intro }`: `llms.txt` und jede Seite auch als `.md` |
| `previewImage` | Vorschaubild geteilter Links, wo die Seite kein eigenes hat |
| `structuredData` | schema.org-Angaben der Startseite je Sprache, sonst `WebSite`; das Vorschaubild kommt als `image` dazu, außer neben `@graph` |
| `starlight` | alles Weitere für Starlight: `logo`, `favicon`, `social`, eigene Bausteine; `social` ersetzt den Link auf `repo` im Kopf |

`createRoutes({ site, languages })` rechnet die Adressen je Sprache aus, etwa für die Fußleiste:
`routes.inEveryLanguage("installation")`. `redirect()` aus `@speicherstadt/docs/redirect` baut die Weiterleitung einer
umgezogenen Seite.

`site` darf einen Unterpfad haben (`https://example.org/projekt`); dann liegt alles darunter, auch Links, die in den
Quellen mit `/` beginnen. Eine eigene `robots.txt` nennt die Adresse mit Unterpfad; Suchmaschinen lesen sie allerdings nur an der Wurzel einer
Domain.

## Front Matter

| Angabe | wird |
|---|---|
| `description` | Pflicht: Text für Suchmaschinen |
| `title`, sonst der Name in `nav`, sonst die erste `#`-Überschrift | Titel; die Seite muss nicht in `nav` stehen |
| `og_title`, `image` | Titel und Vorschaubild geteilter Links |
| `redirect` (oder `weiterleitung`) | die Seite leitet sofort dorthin und behält den Anker; nicht in Suche und Sitemap; steht sie in `nav`, bricht der Build ab |
| `search: { exclude: true }` | nicht in der Suche |
| `hide: [navigation, toc]` | ohne Menü an der Seite oder ohne Inhaltsverzeichnis; eine Startseite in Bildern ohne Menü nimmt die ganze Breite |

Eigene Skripte und Stile einer Seite (`<script src="assets/x.js">`) laufen; `files` muss sie nennen.

## Eigenes Aussehen

Was nur ein Projekt braucht, steht in seinem CSS: `starlight: { customCss: ["./src/styles/projekt.css"] }`. Es kommt
nach den Stilen des Pakets; wer eine Regel überschreibt, braucht mindestens deren Spezifität
(`.sl-markdown-content .x`). Farben und Abstände heißen `--sl-…` und `--dt-…`, nicht `--md-…`.

## Markdown

| Schreibweise | wird |
|---|---|
| `> [!NOTE]`, `TIP`, `IMPORTANT`, `WARNING`, `CAUTION` | Kasten; mit eigenem Titel dahinter, mit `-` oder `+` aufklappbar |
| `!!! typ "Titel"`, `??? typ`, `???+ typ` | Kasten; mit `???` zugeklappt, mit `???+` offen aufklappbar; `!!! typ ""` ohne Titel; alle Typen von Material, unbekannte brechen den Build ab |
| `=== "Titel"` | Tabs; ohne JavaScript steht alles untereinander, `===!` beginnt eine neue Gruppe |
| `{ #anker .klasse target=_blank }` | Attribute an Überschrift, Link, Bild, Hervorhebung oder Absatz |
| `<div markdown>`, `<p markdown>` | Markdown im HTML; `<div class="grid cards" markdown>` um eine Liste gibt Karten |
| `:material-…:`, `:octicons-…:`, `:fontawesome-…:`, `:simple-…:` | Symbol aus `symbols`; fehlt es, bricht der Build ab |
| ` ```mermaid ` | Diagramm |
| ` ```caddy `, ` ```caddyfile ` | Farben wie nginx |

In Tabellen dürfen am Handy nur Codewörter über 14 Zeichen umbrechen (Code aus rohem HTML überall); was dann noch
nicht passt, scrollt in der Tabelle.

Außerdem wird eine Tabelle ohne Kopf, deren Zeilen mit einem Link beginnen, zu Karten.

Links auf `seite.md` und relative Bilder gelten wie auf GitHub, auch aus Unterordnern und in rohem HTML. Bilder liegen
auf der Website an der Wurzel (`docs/adr/x.png` unter `/adr/x.png`). Ausnahme: In Übersetzungen zählt der Sprachordner
nicht mit, `screenshots/a.png` meint auch in `docs/de/` das Bild in `docs/screenshots/`. Unterordner gehören in `pattern`.

In `docsConfig`:

```ts
// Anker wie bei pymdownx.slugs.slugify (case: lower): Umlaute bleiben. Vorgabe "ascii", wie Python-Markdown
anchors: "unicode",
// Name ohne Doppelpunkte → SVG, etwa aus den Dateien von Material Design Icons
symbols: { "material-bug-outline": bugOutline },
// Titel der Kästen sind deutsch oder englisch; für weitere Sprachen:
boxTitles: { fr: { note: "Note", important: "Important" } },
```

## Gebaute Seiten prüfen

Als Skript nach dem Build; es endet mit 1, wenn etwas nicht stimmt. Jede Seite braucht dafür ein Vorschaubild
(`previewImage` oder `image:`).

```ts
import { runCheck } from "@speicherstadt/docs/check";

await runCheck("dist", {
  site: "https://example.org",
  languages: ["en", "de"],
  // Nach Bedarf:
  llms: true, // mit der Option `llms`: llms.txt, und jede Seite nennt ihre Markdown-Fassung
  picturesPerLanguage: true, // übersetzte Seiten zeigen nur Bilder aus docs/screenshots/de/ (oder assets/screenshots/de/)
  dates: false, // ohne git gebaut: fehlende Änderungsdaten nicht melden
  everywhere: ["/impressum/"], // muss auf jeder Seite stehen, etwa aus `footer`
  later: ["/demo/"], // kommt erst nach dem Build dazu
  required: [["index.html", "application/ld+json"]], // muss in dieser Datei stehen, hier aus `structuredData`
});
```

Hinweise machen den Build nicht rot: Titel über 60 Zeichen (mit Projektnamen), Beschreibung unter 70 oder über 160,
doppelte Titel oder Beschreibungen in einer Sprache und eine Startseite, deren Text in keine andere Seite führt.

Das Datum unter jeder Seite kommt aus dem letzten Commit ihrer Datei. Die CI braucht deshalb die ganze Historie
(`fetch-depth: 0`). Ohne git oder außerhalb eines Repositorys (Container, eingehängter Worktree) baut die Website mit
einem Hinweis im Log und ohne Datum; `check` meldet dann „Datum fehlt“, außer mit `dates: false`. In einem flachen Klon
steht kein `lastmod` in der Sitemap.
