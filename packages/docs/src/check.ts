/**
 * Prüft die gebaute Website, was der Build selbst nicht merkt: kaputte interne Links und Anker (auch solche, die den
 * Unterpfad vergessen), die Angaben für Suchmaschinen und Sprachmodelle, die Sprachen (lang, hreflang, Sitemap, Anker der
 * Übersetzungen), Markdown, das als Text stehen blieb, keine Anfragen an fremde Schriften oder CDNs.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pageHints } from "./check-hints.ts";
import { languageProblems, sitemapProblems } from "./check-languages.ts";
import { movedProblems } from "./check-moved.ts";
import { brokenLinks, type LinkRules, type Page, parsePage } from "./check-page.ts";
import { markdownRests } from "./check-text.ts";
import { createRoutes, isPublic, siteOf } from "./languages.ts";

export { languageProblems, sitemapProblems } from "./check-languages.ts";
export { brokenLinks, type Page, parsePage, target } from "./check-page.ts";

export type Rules = LinkRules & {
  /** Kürzel, die erste Sprache liegt ohne Präfix */
  languages: readonly string[];
  /** Was auf jeder Seite stehen muss, etwa die Adresse des Impressums */
  everywhere?: readonly string[];
  /** Übersetzte Seiten zeigen nur Bilder aus dem Ordner ihrer Sprache, /screenshots/de/ */
  picturesPerLanguage?: boolean;
  /** Was in bestimmten Dateien stehen muss: [Datei, Text] */
  required?: readonly (readonly [file: string, text: string])[];
  /** Mit der Option `llms`: llms.txt, und jede Seite nennt ihre Markdown-Fassung */
  llms?: boolean;
  /** false, wo ohne git gebaut wird (Container): Dann fehlt das Datum unter den Seiten mit Absicht */
  dates?: boolean;
};

// HTML erlaubt Großbuchstaben, Leerraum ums „=“ und Werte ohne Anführungszeichen; in srcset steht die Adresse auch weiter hinten
export const FOREIGN =
  /(?:(?:src|href|poster)\s*=\s*["']?|srcset\s*=\s*(?:["'][^"'>]*?)?|url\(\s*["']?|@import\s*["'])(?:https?:)?\/\/(?:fonts\.googleapis|fonts\.gstatic|unpkg|cdn\.jsdelivr)/i;

const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

type Problem = [ok: boolean, problem: string];

/** Was für jede Seite gilt; Weiterleitungen haben nur Titel und noindex. */
const pageProblems = (page: Page, { site, everywhere = [], llms, dates = true }: Rules) => {
  const { path, html, redirect } = page;
  const open = isPublic(site);
  const hidden = redirect || path === "404.html";
  // Ohne öffentliche Adresse steht überall noindex, und es gibt kein canonical
  const indexed = !hidden && (open ? !page.noindex && page.canonical === path : !page.fallback);
  const rules: Problem[] = [
    // Ein <title> als Platzhalter im Text verschluckt den Rest der Seite: &lt;title> schreiben
    [count(html, /<title>/g) === 1, "nicht genau ein <title>"],
    [page.noindex === (hidden || !open), "noindex falsch"],
    [hidden || page.description !== "", "Beschreibung fehlt"],
    [!open || redirect || html.includes('property="og:image"'), "og:image fehlt"],
    ...everywhere.map((text): Problem => [redirect || html.includes(text), `„${text}“ fehlt`]),
    // Das Bild oben ist das Größte beim Öffnen; welche Fassung zu sehen ist, entscheidet erst CSS
    [!/<img(?=[^>]*showcase-cover)(?=[^>]*loading="lazy")/.test(html), "Bild oben lädt erst verzögert"],
    // Ohne Git-Historie fehlte das Datum, ohne dass der Build scheitert
    [!dates || hidden || /class="dt-meta"[^>]*>.*?<time datetime=/s.test(html), "Datum fehlt"],
    // Sonst fände die Suche nach „Update“ jede Seite
    [!/class="dt-meta"(?![^>]*data-pagefind-ignore)/.test(html), "Datum im Suchindex"],
    [!llms || !indexed || page.markdown !== "", "Markdown-Fassung fehlt"],
  ];
  return [
    ...rules.filter(([ok]) => !ok).map(([, problem]) => `${path}: ${problem}`),
    ...markdownRests(html).map((rest) => `${path}: Markdown als Text: ${rest}`),
  ];
};

/** Startseiten unter „/“ und „/de/“, und robots.txt nennt die Sitemap */
const homeRules = ({ site, languages, llms }: Rules): (readonly [string, string])[] => {
  const { address, pagePath, base, site: whole } = createRoutes({ site, languages });
  const index = llms ? [["llms.txt", `](${whole}/index.md)`] as const] : [];
  if (!isPublic(site)) return index;
  return [
    ...languages.map(
      (lang) => [`${pagePath("index", lang).slice(base.length + 1)}index.html`, `<link rel="canonical" href="${address("index", lang)}"`] as const,
    ),
    ["sitemap.xml", `<loc>${site}/</loc>`],
    ["robots.txt", `Sitemap: ${site}/sitemap.xml`],
    ...index,
  ];
};

/** Die Startseite heißt überall „/“, nie „/index.html“ */
const homeAddressProblems = async (files: Set<string>, read: (path: string) => Promise<string>, { site, languages }: Rules) => {
  const { pagePath, base } = createRoutes({ site, languages });
  if (!isPublic(site)) return [];
  const checked = [...languages.map((lang) => `${pagePath("index", lang).slice(base.length + 1)}index.html`), "sitemap.xml"];
  const problems = await Promise.all(
    checked
      .filter((path) => files.has(path))
      .map(async (path) => {
        const text = await read(path);
        return [`"${site}/index.html"`, `<loc>${site}/index.html<`].some((address) => text.includes(address))
          ? [`${path}: ${site}/index.html statt ${site}/`]
          : [];
      }),
  );
  return problems.flat();
};

/** Jede Adresse in llms.txt führt zu einer Datei */
const llmsProblems = (text: string, files: Set<string>, rules: Rules) => {
  const links = [...text.matchAll(/^- \[.*?\]\((\S+?)\)/gm)].map(([, url = ""]) => url);
  const listed = { ...parsePage("llms.txt", "", rules.site), links, own: new Set(links) };
  return brokenLinks(new Map([["llms.txt", listed]]), files, rules);
};

/** Die Dateien der gebauten Website und ihre Seiten */
const readSite = async (dist: string, rules: Rules) => {
  const { later = [] } = rules;
  // Aus DOKU_URL kommt die Adresse gern mit Schrägstrich
  const { site } = siteOf(rules.site);
  const exact = { ...rules, site };
  const files = new Set(await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: dist, onlyFiles: true })));
  const read = (path: string) => readFile(join(dist, path), "utf-8");
  const html = [...files].filter((path) => path.endsWith(".html") && !later.some((start) => `/${path}`.startsWith(start)));
  const pages = new Map(await Promise.all(html.map(async (path) => [path, parsePage(path, await read(path), site)] as const)));
  return { site, exact, files, read, pages };
};

/** Alle Probleme der gebauten Website, je eine Zeile */
export const check = async (dist: string, rules: Rules) => {
  const { required = [] } = rules;
  const { site, exact, files, read, pages } = await readSite(dist, rules);
  const styles = [...files].filter((path) => path.endsWith(".css"));
  const sources = [
    ...[...pages.values()].map((page) => [page.path, page.html] as const),
    ...(await Promise.all(styles.map(async (path) => [path, await read(path)] as const))),
  ];
  const missing = await Promise.all(
    [...homeRules(exact), ...required].map(async ([path, text]) => (files.has(path) && (await read(path)).includes(text) ? [] : [`${path}: „${text}“ fehlt`])),
  );
  return [
    ...(pages.size ? [] : [`${dist}: keine Seiten`]),
    ...missing.flat(),
    ...[...pages.values()].flatMap((page) => pageProblems(page, exact)),
    ...(await homeAddressProblems(files, read, exact)),
    ...(rules.llms && files.has("llms.txt") ? llmsProblems(await read("llms.txt"), files, exact) : []),
    ...brokenLinks(pages, files, exact),
    ...movedProblems(pages, exact),
    ...languageProblems(pages, exact),
    ...(files.has("sitemap.xml") ? sitemapProblems(await read("sitemap.xml"), pages, site) : []),
    ...sources.filter(([, text]) => FOREIGN.test(text)).map(([path]) => `${path}: fremde Quelle`),
  ];
};

/** Was besser sein könnte, etwa zu lange Titel, je eine Zeile; anders als `check` kein Grund, den Build abzubrechen */
export const hints = async (dist: string, rules: Rules) => {
  const { exact, pages } = await readSite(dist, rules);
  return pageHints(pages, exact);
};

/** Für ein Skript: schreibt Hinweise und Probleme heraus und endet mit 1, wenn es Probleme gibt */
export const runCheck = async (dist: string, rules: Rules) => {
  const [problems, found] = await Promise.all([check(dist, rules), hints(dist, rules)]);
  found.forEach((hint) => {
    console.warn(`Hinweis: ${hint}`);
  });
  problems.forEach((problem) => {
    console.error(problem);
  });
  console.log(`${problems.length} Fehler, ${found.length} Hinweise in ${dist}`);
  process.exit(problems.length ? 1 : 0);
};
