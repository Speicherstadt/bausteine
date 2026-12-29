/** Sprachen: lang, hreflang, Ersatzseiten, Anker der Übersetzungen und die Sitemap. */
import { fileOf, type Page } from "./check-page.ts";
import { isPublic, siteOf } from "./languages.ts";

type Rules = { site: string; languages: readonly string[]; picturesPerLanguage?: boolean };

const sameMap = (a: Map<string, string>, b: Map<string, string>) => a.size === b.size && [...a].every(([key, value]) => b.get(key) === value);

const only = (a: Set<string>, b: Set<string>) => [...a].filter((id) => !b.has(id)).join(", ") || "–";

/** Die Sprache aus dem Pfad und die Datei der Seite in der ersten Sprache */
const languageOf = (path: string, [root = "en", ...others]: readonly string[]) => {
  const lang = others.find((other) => path.startsWith(`${other}/`));
  return { lang: lang ?? root, original: lang ? path.slice(lang.length + 1) : path };
};

/** hreflang nur zwischen Übersetzungen, und dann auf allen Seiten dasselbe */
const alternateProblems = (page: Page, pages: Map<string, Page>, languages: readonly string[]) => {
  if (!page.alternates.size) return [];
  const [root = "en"] = languages;
  const { original } = languageOf(page.path, languages);
  const fileIn = (lang: string) => (lang === root || lang === "x-default" ? original : `${lang}/${original}`);
  const translations = [...page.alternates].filter(([lang]) => lang !== root && lang !== "x-default");
  const complete =
    translations.length > 0 &&
    page.alternates.has(root) &&
    page.alternates.has("x-default") &&
    [...page.alternates].every(([lang, file]) => [...languages, "x-default"].includes(lang) && file === fileIn(lang)) &&
    [...page.alternates.values()].includes(page.path);
  if (!complete) return [`${page.path}: hreflang falsch`];
  return [...new Set(page.alternates.values())].flatMap((other) => {
    const back = pages.get(other)?.alternates;
    return back && sameMap(back, page.alternates) ? [] : [`${page.path}: hreflang nicht wechselseitig mit ${other}`];
  });
};

/** Bilder aus screenshots/ (auch /assets/screenshots/), die nicht aus dem Ordner dieser Sprache (screenshots/de/) kommen */
const foreignPictures = ({ path, html }: Page, lang: string, site: string) => {
  const { origin, base } = siteOf(site);
  const urls = [...html.matchAll(/["']([^"'#\s]*\/screenshots\/[^"'#]+)/g)].map(([, url = ""]) =>
    url.replace(origin, "").replace(new RegExp(`^${base}(?=/)`), ""),
  );
  const foreign = urls.filter((url) => url.startsWith("/") && !url.includes(`/screenshots/${lang}/`));
  return [...new Set(foreign)].map((url) => `${path}: Bild nicht auf ${lang}: ${url}`);
};

/** Eine Seite unter /de/ ist eine Übersetzung oder verweist mit canonical auf die in der ersten Sprache. */
const translationProblems = (page: Page, pages: Map<string, Page>, { site, languages, picturesPerLanguage }: Rules) => {
  const { lang, original: path } = languageOf(page.path, languages);
  const open = isPublic(site);
  if (open ? page.canonical !== page.path : page.fallback) {
    return [
      ...(!open || page.canonical === path ? [] : [`${page.path}: canonical falsch`]),
      ...(page.alternates.size ? [`${page.path}: hreflang auf einer nicht übersetzten Seite`] : []),
      ...(page.html.includes("data-pagefind-body") ? [`${page.path}: Ersatzseite steht im Suchindex`] : []),
    ];
  }
  const original = pages.get(path);
  if (!original) return [`${page.path}: ${path} fehlt`];
  // Ändert sich das Original, fällt hier auf, dass die Übersetzung noch die alte ist
  const missing = only(original.anchors, page.anchors);
  const extra = only(page.anchors, original.anchors);
  return [
    ...(picturesPerLanguage ? foreignPictures(page, lang, site) : []),
    ...(!open || page.alternates.size ? [] : [`${page.path}: hreflang fehlt`]),
    ...(missing === "–" && extra === "–" ? [] : [`${page.path}: Anker anders als in ${path} (nur dort: ${missing}; nur hier: ${extra})`]),
  ];
};

export const languageProblems = (pages: Map<string, Page>, rules: Rules) =>
  [...pages.values()]
    .filter((page) => !page.redirect)
    .flatMap((page) => {
      const { lang } = languageOf(page.path, rules.languages);
      return [
        ...(page.lang === lang ? [] : [`${page.path}: lang="${page.lang}" statt "${lang}"`]),
        ...alternateProblems(page, pages, rules.languages),
        ...(lang === rules.languages[0] ? [] : translationProblems(page, pages, rules)),
      ];
    });

/** In der Sitemap stehen genau die eigenständigen Seiten, mit dem hreflang der Seite. */
export const sitemapProblems = (xml: string, pages: Map<string, Page>, site: string) => {
  const entries = new Map(
    [...xml.matchAll(/<url>(.*?)<\/url>/gs)].map(([, entry = ""]) => {
      const file = (url: string) => fileOf(new URL(url, `${site}/`), site);
      const links = [...entry.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)];
      return [file(entry.match(/<loc>(.*?)<\/loc>/)?.[1] ?? ""), new Map(links.map(([, lang = "", url = ""]) => [lang, file(url)]))];
    }),
  );
  const own = new Set([...pages.values()].filter((page) => !page.redirect && !page.noindex && page.canonical === page.path).map((page) => page.path));
  return [
    ...[...entries].flatMap(([path, alternates]) => {
      if (!own.has(path)) return [`sitemap.xml: ${path} gehört nicht hinein`];
      const same = sameMap(alternates, pages.get(path)?.alternates ?? new Map());
      return same ? [] : [`sitemap.xml: ${path} mit anderem hreflang als die Seite`];
    }),
    ...[...own].filter((path) => !entries.has(path)).map((path) => `sitemap.xml: ${path} fehlt`),
  ];
};
