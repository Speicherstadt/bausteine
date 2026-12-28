/**
 * Die Adressen je Sprache. Die erste Sprache liegt ohne Präfix, jede weitere unter ihrem Kürzel (/de/). Übersetzt sind
 * nur die Seiten, die es in docs/<kürzel>/ gibt; für alle anderen baut Starlight dort eine Ersatzseite mit dem Text der
 * ersten Sprache.
 */
export type Route = { page: string; lang: string };

/** Eine Website mit öffentlicher Adresse; sonst ist `site` nur ihr Unterpfad, etwa ein Handbuch in einer App */
export const isPublic = (site: string) => /^https?:/.test(site);

const PLAIN = /^(\/(?!\.{1,2}(\/|$))[A-Za-z0-9._~-]+)*$/;

/**
 * `site` in Ursprung und Unterpfad („/projekt“, ohne Unterpfad ""). Ein Schrägstrich am Ende ist egal. Der Unterpfad
 * landet in Seiten und Dateinamen, deshalb nur schlichte Zeichen, und so geschrieben, wie der Browser ihn liest.
 * Ohne öffentliche Adresse beginnt `site` mit /, und `origin` ist leer.
 */
export const siteOf = (input: string) => {
  const text = input.replace(/\/$/, "");
  const local = input.startsWith("/");
  const url = !local && URL.canParse(text) ? new URL(text) : undefined;
  const base = local ? text : (url?.pathname.replace(/\/$/, "") ?? "");
  const valid = local ? PLAIN.test(base) : url && /^https?:$/.test(url.protocol) && `${url.origin}${base}` === text;
  if (!valid || !PLAIN.test(base)) {
    throw new Error(`site: „${input}“ muss eine Adresse wie https://example.org/projekt oder nur ein Unterpfad wie /projekt sein`);
  }
  return { site: local ? base || "/" : text, origin: url?.origin ?? "", base };
};

/** Sonst entstünden Adressen, die niemand findet. */
const assertSupported = (languages: readonly string[]) => {
  const unknown = languages.find((lang) => !/^[a-z]{2,3}$/.test(lang));
  if (unknown) throw new Error(`languages: „${unknown}“ geht nicht, nur Kürzel ohne Region wie de`);
};

export const createRoutes = ({ site, languages }: { site: string; languages: readonly string[] }) => {
  assertSupported(languages);
  const { origin, base } = siteOf(site);
  const whole = `${origin}${base}`;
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
