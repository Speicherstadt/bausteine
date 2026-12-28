/** Der Link „Doku“ im Kopf: wohin er führt und ob man schon dort ist (components/DocsLink.astro). */

type Entry = { type: "link"; href: string } | { type: "group"; entries: readonly Entry[] };

const hrefs = (entries: readonly Entry[]): string[] => entries.flatMap((entry) => (entry.type === "link" ? [entry.href] : hrefs(entry.entries)));

export type DocsLinkInput = {
  /** Die Seitenleiste in der Sprache der Seite; die Startseite heißt darin schon „/“ */
  sidebar: readonly Entry[];
  /** false: kein Link; die Adresse einer Seite aus der Option, sonst die erste im Menü nach der Startseite */
  target: false | string | undefined;
  /** Adresse der Startseite dieser Sprache */
  home: string;
  /** Adresse der aufgerufenen Seite; fehlt auf der 404-Seite */
  page: string | undefined;
};

export const docsLink = ({ sidebar, target, home, page }: DocsLinkInput) => {
  if (target === false) return undefined;
  const href = target ?? hrefs(sidebar).find((other) => other !== home);
  if (!href) return undefined;
  // „page“ auf der Seite selbst, „true“ überall sonst in der Doku, also außerhalb der Startseite
  const elsewhere = page && page !== home ? ("true" as const) : undefined;
  return { href, current: page === href ? ("page" as const) : elsewhere };
};

export const docsLabel = (lang: string) => (lang.startsWith("de") ? "Doku" : "Docs");
