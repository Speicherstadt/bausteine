/** Angaben für Suchmaschinen und Link-Vorschauen, die route-data.ts in den Kopf setzt. */

export type Entry = { type: "link"; label: string; href: string; isCurrent: boolean } | { type: "group"; label: string; entries: readonly Entry[] };

type Link = Extract<Entry, { type: "link" }>;
type Group = Extract<Entry, { type: "group" }>;

/** Der Weg im Menü zur aktuellen Seite: die Gruppen von außen nach innen und ihr Eintrag */
const trail = (entries: readonly Entry[], groups: Group[] = []): { groups: Group[]; link: Link } | undefined => {
  for (const entry of entries) {
    if (entry.type === "link" && entry.isCurrent) return { groups, link: entry };
    const found = entry.type === "group" ? trail(entry.entries, [...groups, entry]) : undefined;
    if (found) return found;
  }
  return undefined;
};

const firstHref = (entry: Entry): string | undefined => (entry.type === "link" ? entry.href : entry.entries.map(firstHref).find(Boolean));

/**
 * BreadcrumbList (https://developers.google.com/search/docs/appearance/structured-data/breadcrumb) nach dem Menü, nur
 * für Seiten in einer Gruppe. Google verlangt für jede Stufe außer der letzten eine Adresse; eine Gruppe hat keine
 * eigene, also zeigt sie auf ihre erste Seite. Ist das die Seite selbst, fällt die Stufe weg.
 */
export const breadcrumbs = ({ sidebar, origin, home }: { sidebar: readonly Entry[]; origin: string; home: { name: string; url: string } }) => {
  const found = trail(sidebar);
  if (!found) return undefined;
  const page = { name: found.link.label, url: `${origin}${found.link.href}` };
  const levels = found.groups
    .map((group) => ({ name: group.label, url: `${origin}${firstHref(group)}` }))
    .filter(({ url }, at, all) => url !== page.url && url !== home.url && all.findIndex((other) => other.url === url) === at);
  if (!levels.length) return undefined;
  return {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [home, ...levels, page].map(({ name, url }, at) => ({ "@type": "ListItem", position: at + 1, name, item: url })),
  };
};

/** Für die Startseite, wenn das Projekt keine eigenen Angaben hat: sagt Suchmaschinen, wie die Website heißt */
export const website = ({ name, url, lang, description }: { name: string; url: string; lang: string; description: string }) => ({
  "@context": "https://schema.org",
  "@type": "WebSite",
  name,
  url,
  inLanguage: lang,
  description,
});
