/**
 * Die Adressen je Sprache. Die erste Sprache liegt ohne Präfix, jede weitere unter ihrem Kürzel (/de/). Übersetzt sind
 * nur die Seiten, die es in docs/<kürzel>/ gibt; für alle anderen baut Starlight dort eine Ersatzseite mit dem Text der
 * ersten Sprache.
 */
export type Route = { page: string; lang: string };

export const createRoutes = ({ site, languages }: { site: string; languages: readonly string[] }) => {
  const [root = "en", ...others] = languages;

  /** `route.id` von Starlight ("" und "de" sind die Startseiten) oder die id eines Eintrags aus docs/ */
  const splitRoute = (id: string): Route => {
    const lang = others.find((other) => id === other || id.startsWith(`${other}/`));
    return { page: (lang ? id.slice(lang.length + 1) : id) || "index", lang: lang ?? root };
  };

  const pagePath = (page: string, lang: string) => `${lang === root ? "/" : `/${lang}/`}${page === "index" ? "" : `${page}.html`}`;

  const address = (page: string, lang: string) => `${site}${pagePath(page, lang)}`;

  /** Die Sprachfassungen einer übersetzten Seite, für hreflang in Kopf und Sitemap */
  const alternates = (page: string, translations: readonly string[]) =>
    [...languages.filter((lang) => lang === root || translations.includes(lang)), "x-default"].map(
      (lang) => [lang, address(page, lang === "x-default" ? root : lang)] as const,
    );

  /** Der Pfad in jeder Sprache, für die Fußleiste */
  const inEveryLanguage = (page: string) => Object.fromEntries(languages.map((lang) => [lang, pagePath(page, lang)]));

  return { root, others, splitRoute, pagePath, address, alternates, inEveryLanguage };
};

export type Routes = ReturnType<typeof createRoutes>;
