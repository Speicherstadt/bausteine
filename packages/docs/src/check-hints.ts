/**
 * Hinweise zu den gebauten Seiten: Sie machen den Build nicht rot. Längen nach dem, was Suchmaschinen in etwa anzeigen;
 * eine feste Grenze gibt es dort nicht.
 */
import { type LinkRules, type Page, target } from "./check-page.ts";
import { createRoutes } from "./languages.ts";

type Rules = LinkRules & { languages: readonly string[] };

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTMLRewriter liefert Text und Attribute so, wie sie in der Datei stehen */
const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? all;
    const hex = name[1]?.toLowerCase() === "x";
    return String.fromCodePoint(Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10));
  });

/** Zeichen, nicht UTF-16-Einheiten */
const length = (text: string) => [...text].length;

/** Nur was in Suchergebnissen stehen kann: keine Weiterleitungen, 404 oder Ersatzseiten */
const listed = (page: Page) => !page.redirect && !page.noindex && page.canonical === page.path;

const lengthHints = ({ path, title, description }: Page) => {
  const name = length(decode(title).trim());
  const text = length(decode(description).trim());
  return [
    ...(name > 60 ? [`${path}: Titel hat ${name} Zeichen (höchstens 60)`] : []),
    // Eine fehlende Beschreibung ist schon ein Fehler
    ...(text && (text < 70 || text > 160) ? [`${path}: Beschreibung hat ${text} Zeichen (70 bis 160)`] : []),
  ];
};

/** Je Sprache: Eine Übersetzung darf heißen wie ihr Original */
const duplicates = (pages: readonly Page[], name: string, value: (page: Page) => string) => {
  const groups = new Map<string, string[]>();
  for (const page of pages) {
    if (!value(page)) continue;
    const key = `${page.lang} ${value(page)}`;
    groups.set(key, [...(groups.get(key) ?? []), page.path]);
  }
  return [...groups.values()].filter((paths) => paths.length > 1).map((paths) => `${paths.sort().join(", ")}: ${name} doppelt`);
};

/** Startseiten, deren Hauptteil auf keine andere Seite der Website führt, obwohl es welche gibt */
const homeHints = (pages: Map<string, Page>, rules: Rules) => {
  const { pagePath, base } = createRoutes(rules);
  const homes = new Set(rules.languages.map((lang) => `${pagePath("index", lang).slice(base.length + 1)}index.html`));
  const isDoc = (path: string) => {
    const page = pages.get(path);
    return page !== undefined && !page.redirect && !homes.has(path) && path !== "404.html";
  };
  if (![...pages.keys()].some(isDoc)) return [];
  return [...homes].flatMap((path) => {
    const home = pages.get(path);
    if (!home || home.redirect || !home.html.includes("<main")) return [];
    const leads = home.mainLinks.some((link) => {
      const to = target(path, link, rules);
      return to?.path !== undefined && isDoc(to.path);
    });
    return leads ? [] : [`${path}: kein Link in die Doku im Hauptteil`];
  });
};

export const pageHints = (pages: Map<string, Page>, rules: Rules) => {
  const found = [...pages.values()].filter(listed);
  return [
    ...found.flatMap(lengthHints),
    ...duplicates(found, "Titel", (page) => page.title),
    ...duplicates(found, "Beschreibung", (page) => page.description),
    ...homeHints(pages, rules),
  ].sort();
};
