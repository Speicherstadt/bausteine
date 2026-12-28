/**
 * Prüft die gebaute Website, was der Build selbst nicht merkt: kaputte interne Links und Anker, die Angaben für
 * Suchmaschinen, die Sprachen (lang, hreflang, Sitemap, Anker der Übersetzungen), übersetzte Bilder auf den übersetzten
 * Seiten, keine Anfragen an fremde Schriften oder CDNs.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { createRoutes } from "./languages.ts";

export type Rules = {
  /** https://…, ohne Schrägstrich am Ende */
  site: string;
  /** Kürzel, die erste Sprache liegt ohne Präfix */
  languages: readonly string[];
  /** Pfade, die erst nach dem Build dazukommen, etwa /demo/ */
  later?: readonly string[];
  /** Was auf jeder Seite stehen muss, etwa die Adresse des Impressums */
  everywhere?: readonly string[];
  /** Übersetzte Seiten zeigen nur Bilder aus dem Ordner ihrer Sprache, /screenshots/de/ */
  picturesPerLanguage?: boolean;
  /** Was in bestimmten Dateien stehen muss: [Datei, Text] */
  required?: readonly (readonly [file: string, text: string])[];
};

export const FOREIGN = /(?:(?:src|href)=["']|url\(["']?|@import\s*["'])(?:https?:)?\/\/(?:fonts\.googleapis|fonts\.gstatic|unpkg|cdn\.jsdelivr)/;

export type Page = {
  path: string;
  ids: Set<string>;
  links: string[];
  html: string;
  lang: string;
  canonical: string;
  /** Sprache aus hreflang → Datei */
  alternates: Map<string, string>;
  /** Anker im Text der Seite, ohne die der Oberfläche */
  anchors: Set<string>;
};

/** Die Datei hinter einer Adresse der Website */
const fileOf = (url: URL) =>
  decodeURIComponent(url.pathname)
    .slice(1)
    .replace(/(?<=^|\/)$/, "index.html");

export const parsePage = (path: string, html: string, site: string): Page => {
  const ids = new Set<string>();
  const links: string[] = [];
  const found = { lang: "", canonical: "" };
  const alternates = new Map<string, string>();
  const anchors = new Set<string>();
  new HTMLRewriter()
    .on("html", {
      element(element) {
        found.lang = element.getAttribute("lang") ?? "";
      },
    })
    .on("link[rel=canonical]", {
      element(element) {
        found.canonical = fileOf(new URL(element.getAttribute("href") ?? "", site));
      },
    })
    .on("link[rel=alternate][hreflang]", {
      element(element) {
        const url = new URL(element.getAttribute("href") ?? "", site);
        alternates.set(element.getAttribute("hreflang") ?? "", fileOf(url));
      },
    })
    .on(".sl-markdown-content [id]", {
      element(element) {
        anchors.add(element.getAttribute("id") ?? "");
      },
    })
    // Das Vorschaubild ist kein Link, muss aber genauso als Datei da sein
    .on('meta[property="og:image"]', {
      element(element) {
        links.push(element.getAttribute("content") ?? "");
      },
    })
    .on("*", {
      element(element) {
        const id = element.getAttribute("id");
        if (id) ids.add(id);
        const url = element.getAttribute("href") ?? element.getAttribute("src");
        if (url) links.push(url.replaceAll("&amp;", "&"));
        const srcset = element.getAttribute("srcset")?.split(",") ?? [];
        links.push(...srcset.map((entry) => entry.trim().split(" ")[0] ?? ""));
      },
    })
    .transform(html);
  return { path, ids, links, html, ...found, alternates, anchors };
};

/** Pfad und Anker eines Links auf die eigene Website, sonst nichts. */
export const target = (from: string, link: string, { site, later = [] }: Rules) => {
  const url = new URL(link, `${site}/${from}`);
  if (url.origin !== site || later.some((path) => url.pathname.startsWith(path))) return undefined;
  const path = fileOf(url);
  // #only-light/#only-dark an Bildern sind Schalter für das Thema, keine Anker
  const anchor = decodeURIComponent(url.hash.slice(1)).replace(/^only-(light|dark)$/, "");
  return { path, anchor };
};

export const brokenLinks = (pages: Map<string, Page>, files: Set<string>, rules: Rules) =>
  [...pages.values()].flatMap((page) =>
    page.links.flatMap((link) => {
      const to = target(page.path, link, rules);
      if (!to) return [];
      if (!files.has(to.path)) return [`${page.path}: ${link} (Datei fehlt)`];
      const ids = pages.get(to.path)?.ids;
      return to.anchor && !ids?.has(to.anchor) ? [`${page.path}: ${link} (Anker fehlt)`] : [];
    }),
  );

const isRedirect = ({ html }: Page) => html.includes('http-equiv="refresh"');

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

/** Bilder aus /screenshots/, die nicht aus dem Ordner dieser Sprache (/screenshots/de/) kommen */
const foreignPictures = ({ path, html }: Page, lang: string, site: string) => {
  const urls = [...html.matchAll(/["']([^"'#\s]*\/screenshots\/[^"'#]+)/g)].map(([, url = ""]) => url.replace(site, ""));
  const foreign = urls.filter((url) => url.startsWith("/screenshots/") && !url.startsWith(`/screenshots/${lang}/`));
  return [...new Set(foreign)].map((url) => `${path}: Bild nicht auf ${lang}: ${url}`);
};

/** Eine Seite unter /de/ ist eine Übersetzung oder verweist mit canonical auf die in der ersten Sprache. */
const translationProblems = (page: Page, pages: Map<string, Page>, { site, languages, picturesPerLanguage }: Rules) => {
  const { lang, original: path } = languageOf(page.path, languages);
  if (page.canonical !== page.path) {
    return [
      ...(page.canonical === path ? [] : [`${page.path}: canonical falsch`]),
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
    ...(page.alternates.size ? [] : [`${page.path}: hreflang fehlt`]),
    ...(missing === "–" && extra === "–" ? [] : [`${page.path}: Anker anders als in ${path} (nur dort: ${missing}; nur hier: ${extra})`]),
  ];
};

export const languageProblems = (pages: Map<string, Page>, rules: Rules) =>
  [...pages.values()]
    .filter((page) => !isRedirect(page))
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
      const file = (url: string) => fileOf(new URL(url, site));
      const links = [...entry.matchAll(/hreflang="([^"]+)" href="([^"]+)"/g)];
      return [file(entry.match(/<loc>(.*?)<\/loc>/)?.[1] ?? ""), new Map(links.map(([, lang = "", url = ""]) => [lang, file(url)]))];
    }),
  );
  const own = new Set([...pages.values()].filter((page) => page.canonical === page.path).map((page) => page.path));
  return [
    ...[...entries].flatMap(([path, alternates]) => {
      if (!own.has(path)) return [`sitemap.xml: ${path} gehört nicht hinein`];
      const same = sameMap(alternates, pages.get(path)?.alternates ?? new Map());
      return same ? [] : [`sitemap.xml: ${path} mit anderem hreflang als die Seite`];
    }),
    ...[...own].filter((path) => !entries.has(path)).map((path) => `sitemap.xml: ${path} fehlt`),
  ];
};

const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

/** Was für jede Seite gilt; Weiterleitungen haben nur Titel und noindex. */
const pageProblems = (page: Page, everywhere: readonly string[]) => {
  const { path, html } = page;
  const redirect = isRedirect(page);
  const hidden = redirect || path === "404.html";
  const rules: [boolean, string][] = [
    // Ein <title> als Platzhalter im Text verschluckt den Rest der Seite: &lt;title> schreiben
    [count(html, /<title>/g) === 1, "nicht genau ein <title>"],
    [hidden === /name="robots" content="noindex"/.test(html), "noindex falsch"],
    [redirect || html.includes('property="og:image"'), "og:image fehlt"],
    ...everywhere.map((text): [boolean, string] => [redirect || html.includes(text), `„${text}“ fehlt`]),
    // Das Bild oben ist das Größte beim Öffnen; welche Fassung zu sehen ist, entscheidet erst CSS
    [!/<img(?=[^>]*showcase-cover)(?=[^>]*loading="lazy")/.test(html), "Bild oben lädt erst verzögert"],
    // Ohne Git-Historie fehlte das Datum, ohne dass der Build scheitert
    [hidden || /class="dt-meta">.*?<time datetime=/s.test(html), "Datum fehlt"],
  ];
  return rules.filter(([ok]) => !ok).map(([, problem]) => `${path}: ${problem}`);
};

/** Startseiten unter „/“ und „/de/“, und robots.txt nennt die Sitemap */
const homeRules = ({ site, languages }: Rules): (readonly [string, string])[] => {
  const { address, pagePath } = createRoutes({ site, languages });
  return [
    ...languages.map((lang) => [`${pagePath("index", lang).slice(1)}index.html`, `<link rel="canonical" href="${address("index", lang)}"`] as const),
    ["sitemap.xml", `<loc>${site}/</loc>`],
    ["robots.txt", `Sitemap: ${site}/sitemap.xml`],
  ];
};

/** Alle Probleme der gebauten Website, je eine Zeile */
export const check = async (dist: string, rules: Rules) => {
  const { site, everywhere = [], later = [], required = [] } = rules;
  const files = new Set(await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: dist, onlyFiles: true })));
  const read = (path: string) => readFile(join(dist, path), "utf-8");
  const html = [...files].filter((path) => path.endsWith(".html") && !later.some((start) => `/${path}`.startsWith(start)));
  const pages = new Map(await Promise.all(html.map(async (path) => [path, parsePage(path, await read(path), site)] as const)));
  const styles = [...files].filter((path) => path.endsWith(".css"));
  const sources = [
    ...[...pages.values()].map((page) => [page.path, page.html] as const),
    ...(await Promise.all(styles.map(async (path) => [path, await read(path)] as const))),
  ];
  const missing = await Promise.all(
    [...homeRules(rules), ...required].map(async ([path, text]) => (files.has(path) && (await read(path)).includes(text) ? [] : [`${path}: „${text}“ fehlt`])),
  );
  return [
    ...(pages.size ? [] : [`${dist}: keine Seiten`]),
    ...missing.flat(),
    ...[...pages.values()].flatMap((page) => pageProblems(page, everywhere)),
    ...brokenLinks(pages, files, rules),
    ...languageProblems(pages, rules),
    ...(files.has("sitemap.xml") ? sitemapProblems(await read("sitemap.xml"), pages, site) : []),
    ...sources.filter(([, text]) => FOREIGN.test(text)).map(([path]) => `${path}: fremde Quelle`),
  ];
};

/** Für ein Skript: schreibt die Probleme heraus und endet mit 1, wenn es welche gibt */
export const runCheck = async (dist: string, rules: Rules) => {
  const problems = await check(dist, rules);
  problems.forEach((problem) => {
    console.error(problem);
  });
  console.log(`${problems.length} Fehler in ${dist}`);
  process.exit(problems.length ? 1 : 0);
};
