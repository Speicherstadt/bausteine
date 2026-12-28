/**
 * Die Adressen je Sprache. Die erste Sprache liegt ohne Präfix, jede weitere unter ihrem Kürzel (/de/). Übersetzt sind
 * nur die Seiten, die es in docs/<kürzel>/ gibt; für alle anderen baut Starlight dort eine Ersatzseite mit dem Text der
 * ersten Sprache.
 */
export type Route = { page: string; lang: string };

/**
 * `site` in Ursprung und Unterpfad („/stellwerk“, ohne Unterpfad ""). Ein Schrägstrich am Ende ist egal. Der Unterpfad
 * landet in Seiten und Dateinamen, deshalb nur schlichte Zeichen, und so geschrieben, wie der Browser ihn liest.
 */
export const siteOf = (input: string) => {
  const text = input.replace(/\/$/, "");
  const url = URL.canParse(text) ? new URL(text) : undefined;
  const base = url?.pathname.replace(/\/$/, "") ?? "";
  const plain = base === "" || /^(\/[A-Za-z0-9._~-]+)+$/.test(base);
  if (!url || !/^https?:$/.test(url.protocol) || !plain || `${url.origin}${base}` !== text) {
    throw new Error(`site: „${input}“ muss eine Adresse wie https://example.org oder https://example.org/projekt sein`);
  }
  return { site: text, origin: url.origin, base };
};

/** Sonst entstünden Adressen, die niemand findet. */
const assertSupported = (languages: readonly string[]) => {
  const unknown = languages.find((lang) => !/^[a-z]{2,3}$/.test(lang));
  if (unknown) throw new Error(`languages: „${unknown}“ geht nicht, nur Kürzel ohne Region wie de`);
};

export const createRoutes = ({ site, languages }: { site: string; languages: readonly string[] }) => {
  assertSupported(languages);
  const { origin, base, site: whole } = siteOf(site);
  const [root = "en", ...others] = languages;

  /** `route.id` von Starlight ("" und "de" sind die Startseiten) oder die id eines Eintrags aus docs/ */
  const splitRoute = (id: string): Route => {
    const lang = others.find((other) => id === other || id.startsWith(`${other}/`));
    return { page: (lang ? id.slice(lang.length + 1) : id) || "index", lang: lang ?? root };
  };

  const folder = (lang: string) => (lang === root ? "/" : `/${lang}/`);

  /** Ab der Wurzel des Servers, also mit dem Unterpfad */
  const pagePath = (page: string, lang: string) => `${base}${folder(lang)}${page === "index" ? "" : `${page}.html`}`;

  const address = (page: string, lang: string) => `${origin}${pagePath(page, lang)}`;

  /** Dieselbe Seite als Markdown, für Sprachmodelle (llms.ts) */
  const markdownAddress = (page: string, lang: string) => `${whole}${folder(lang)}${page}.md`;

  /** Die Sprachfassungen einer übersetzten Seite, für hreflang in Kopf und Sitemap */
  const alternates = (page: string, translations: readonly string[]) =>
    [...languages.filter((lang) => lang === root || translations.includes(lang)), "x-default"].map(
      (lang) => [lang, address(page, lang === "x-default" ? root : lang)] as const,
    );

  /** Der Pfad in jeder Sprache, für die Fußleiste */
  const inEveryLanguage = (page: string) => Object.fromEntries(languages.map((lang) => [lang, pagePath(page, lang)]));

  return { root, others, base, site: whole, splitRoute, pagePath, address, markdownAddress, alternates, inEveryLanguage };
};

export type Routes = ReturnType<typeof createRoutes>;
