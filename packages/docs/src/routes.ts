/** Die Adressen dieser Website, für alles, was Astro baut (nicht für die Konfiguration: dort gibt es das Modul noch nicht) */
import { getCollection } from "astro:content";
import { languages, site } from "virtual:docs-theme";
import { createRoutes, type Route } from "./languages.ts";

export const routes = createRoutes({ site, languages });

/** Alle Seiten aus docs/, ohne die Ersatzseiten der nicht übersetzten */
export const allRoutes = async (): Promise<Route[]> => {
  const entries: { id: string }[] = await getCollection("docs");
  return entries.map(({ id }) => routes.splitRoute(id));
};

/** Seite → die weiteren Sprachen, in denen es sie gibt */
export const translations = async (): Promise<ReadonlyMap<string, string[]>> => {
  const translated = (await allRoutes()).filter(({ lang }) => lang !== routes.root);
  return new Map(translated.map(({ page }) => [page, translated.filter((other) => other.page === page).map(({ lang }) => lang)]));
};
