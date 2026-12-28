import type { StarlightUserConfig } from "@astrojs/starlight/types";
import type { Accent } from "./accent.ts";
import type { CardIcons } from "./markdown/cards.ts";
import type { MarkdownOptions } from "./markdown/remark.ts";
import type { MovedAnchors } from "./moved.ts";
import type { Nav } from "./nav.ts";
import type { Text } from "./text.ts";

type Link = { label: Text; href: Text };

export type Footer = {
  /** Ein, zwei Sätze unter dem Logo */
  claim: Text;
  columns: { title: Text; links: Link[] }[];
  /** Die letzte Zeile: Rechte, Impressum, Datenschutz und ein Hinweis, etwa zu Marken */
  legal: { text: Text; links: Link[]; note?: Text };
};

export type ThemeOptions = {
  /**
   * https://example.org oder mit Unterpfad https://example.org/projekt. Ohne öffentliche Adresse (internes Handbuch) nur
   * der Unterpfad wie /doku, oder nichts an der Wurzel: dann noindex, ohne canonical, Sitemap und robots.txt
   */
  site?: string;
  /** Der Ordner der Quellen neben website/, Vorgabe docs; derselbe gehört an `docsLoader` */
  docsDir?: string;
  /** Kürzel → Name; die erste Sprache liegt ohne Präfix, die weiteren unter /<kürzel>/ und in docs/<kürzel>/ */
  languages: Readonly<Record<string, string>>;
  /** Farbe für Links, den aktiven Menüpunkt und Kanten; als Text auf Weiß und auf Schwarz lesbar (4,5:1) */
  accent: Accent;
  /** Steht im Kopf neben dem Repository */
  version?: string;
  footer?: Footer;
  /** Welche Bilder in docs/ als WebP in passenden Breiten kommen; sonst alle PNG in docs/screenshots/ */
  pictures?: string | readonly string[];
  /** Was aus docs/ unter derselben Adresse ausgeliefert wird, etwa ["*.png", "assets/**", "robots.txt"] */
  files?: readonly string[];
  /** Umgezogene Abschnitte, etwa { mail: { filter: "regeln", urlaub: "regeln#abwesenheit" } } */
  movedAnchors?: MovedAnchors;
  /** /api/ führt auf api.html */
  shortLinks?: boolean;
  /** llms.txt und jede Seite auch als .md; `intro` steht in llms.txt unter der Zusammenfassung */
  llms?: boolean | { intro?: string };
  /** Vorschaubild geteilter Links, wo die Seite kein eigenes `image:` hat; Pfad ab der Startseite ohne / am Anfang */
  previewImage?: Text;
  /** „Doku“ im Kopf: eine andere Seite als die erste im Menü nach der Startseite (Datei ohne .md), false ohne Link */
  docsLink?: false | string;
  /** schema.org-Angaben der Startseite je Sprache; das Bild kommt dazu, außer neben @graph */
  structuredData?: Readonly<Record<string, object>>;
};

export type DocsOptions = ThemeOptions &
  MarkdownOptions & {
    title: string;
    description: string;
    nav: Nav;
    /** Symbole der Karten: Seite → SVG, etwa { mail: Mail } aus lucide-static */
    icons?: CardIcons;
    /**
     * Das Repository auf GitHub, für den Kopf und „Seite bearbeiten“; die Website liegt darin in website/. Ohne: kein
     * Link, keine Sterne und keine Anfrage an GitHub
     */
    repo?: string;
    /** Alles Weitere für Starlight, etwa logo, favicon und social (ersetzt den Link auf `repo`) */
    starlight?: Omit<StarlightUserConfig, "title" | "description" | "sidebar" | "locales" | "defaultLocale">;
  };
