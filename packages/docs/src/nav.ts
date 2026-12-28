/**
 * Die Seitenleiste. Der Name einer Seite ist auch ihr Titel (Browser-Tab, Vorschau eines Links, „vorige/nächste Seite“);
 * die Überschrift auf der Seite steht im Markdown selbst. Hat eine Seite im Front Matter `title:`, ist der ihr Titel.
 */
type Labels = readonly [label: string, ...translations: string[]];

/** Datei ohne .md, dann der Name in jeder Sprache in der Reihenfolge von `languages` */
export type NavPage = readonly [slug: string, ...labels: Labels];
export type NavGroup = { label: string | Labels; collapsed?: boolean; items: Nav };
export type Nav = readonly (NavPage | NavGroup)[];

type Named = { label: string; translations: Record<string, string> };
export type SidebarItem = Named & ({ slug: string } | { collapsed: boolean; items: SidebarItem[] });

const isPage = (entry: NavPage | NavGroup): entry is NavPage => Array.isArray(entry);

const pages = (nav: Nav): NavPage[] => nav.flatMap((entry) => (isPage(entry) ? [entry] : pages(entry.items)));

/** Eintrag aus docs/ → Titel: „mail“, für die Übersetzungen „de“ (Startseite) und „de/mail“ */
export const titles = (nav: Nav, languages: readonly string[]): ReadonlyMap<string, string> =>
  new Map(
    pages(nav).flatMap(([slug, label, ...translations]) => [
      [slug, label] as const,
      ...translations.map((text, at) => {
        const lang = languages[at + 1] ?? "";
        return [slug === "index" ? lang : `${lang}/${slug}`, text] as const;
      }),
    ]),
  );

export const sidebar = (nav: Nav, languages: readonly string[]): SidebarItem[] => {
  const named = ([label, ...translations]: Labels): Named => ({
    label,
    translations: Object.fromEntries(translations.map((text, at) => [languages[at + 1] ?? "", text])),
  });
  return nav.map((entry) => {
    if (isPage(entry)) {
      const [slug, ...labels] = entry;
      return { slug, ...named(labels) };
    }
    const { label, collapsed = false, items } = entry;
    return { ...named(typeof label === "string" ? [label] : label), collapsed, items: sidebar(items, languages) };
  });
};
