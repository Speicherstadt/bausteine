/** Die Adressen dieser Website, für alles, was Astro baut (nicht für die Konfiguration: dort gibt es das Modul noch nicht) */
import { getCollection } from "astro:content";
import { languages, site } from "virtual:docs-theme";
import { createRoutes } from "./languages.ts";

export const routes = createRoutes({ site, languages });

type Entry = { id: string; data: { redirect?: string | undefined; lastUpdated?: Date | boolean | undefined } };

/** Die Seiten aus docs/ (ohne Ersatzseiten), die gefunden werden sollen: ohne Weiterleitungen und 404 */
export const indexedPages = async () => {
  const entries: Entry[] = await getCollection("docs");
  return entries
    .filter(({ id, data }) => !data.redirect && id !== "404")
    .map(({ id, data }) => ({ id, updated: data.lastUpdated instanceof Date ? data.lastUpdated : undefined, ...routes.splitRoute(id) }));
};

/** Die Namen aller Seiten aus docs/, auch der Weiterleitungen */
export const pageNames = async (): Promise<ReadonlySet<string>> => {
  const entries: Entry[] = await getCollection("docs");
  return new Set(entries.map(({ id }) => routes.splitRoute(id).page));
};

/** Die Adressen aller Weiterleitungen in einer Sprache */
export const redirectPaths = async (lang: string): Promise<ReadonlySet<string>> => {
  const entries: Entry[] = await getCollection("docs");
  return new Set(entries.filter(({ data }) => data.redirect).map(({ id }) => routes.pagePath(routes.splitRoute(id).page, lang)));
};

/** Seite → die weiteren Sprachen, in denen es sie gibt */
export const translations = async (): Promise<ReadonlyMap<string, string[]>> => {
  const translated = (await indexedPages()).filter(({ lang }) => lang !== routes.root);
  return new Map(translated.map(({ page }) => [page, translated.filter((other) => other.page === page).map(({ lang }) => lang)]));
};
