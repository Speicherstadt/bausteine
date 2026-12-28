/**
 * Die Adressen je Sprache. Die erste Sprache liegt ohne Präfix, jede weitere unter ihrem Kürzel (/de/). Übersetzt sind
 * nur die Seiten, die es in docs/<kürzel>/ gibt; für alle anderen baut Starlight dort eine Ersatzseite mit dem Text der
 * ersten Sprache.
 */
export type Route = { page: string; lang: string };

/** Sonst entstünden Adressen, die niemand findet, und die Prüfung hielte eigene Links für fremde. */
const assertSupported = (site: string, languages: readonly string[]) => {
  if (new URL(site).origin !== site) throw new Error(`site: „${site}“ muss eine Adresse ohne Pfad und ohne Schrägstrich am Ende sein`);
  const unknown = languages.find((lang) => !/^[a-z]{2,3}$/.test(lang));
  if (unknown) throw new Error(`languages: „${unknown}“ geht nicht, nur Kürzel ohne Region wie de`);
};

export const createRoutes = ({ site, languages }: { site: string; languages: readonly string[] }) => {
  assertSupported(site, languages);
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
