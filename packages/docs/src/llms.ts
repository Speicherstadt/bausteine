/**
 * Die Doku für Sprachmodelle und Agenten (Option `llms`): jede Seite auch als Markdown unter derselben Adresse mit .md
 * statt .html, dazu llms.txt (https://llmstxt.org/). Geliefert von pages/llms.txt.ts und pages/markdown.ts.
 */
import type { Nav } from "./nav.ts";

export type LlmsPage = { slug: string; title: string; description: string; url: string };

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** Die Quelle einer Seite ohne ihr Front Matter, davor Titel, Beschreibung und Adresse */
export const markdownPage = ({ title, description, url, body }: { title: string; description: string; url: string; body: string }) =>
  `---\ntitle: ${JSON.stringify(title)}\ndescription: ${JSON.stringify(oneLine(description))}\nurl: ${url}\n---\n\n${body.replace(/^\n+|\n+$/g, "")}\n`;

const slugsIn = (nav: Nav): string[] => nav.flatMap((entry) => (Array.isArray(entry) ? [entry[0]] : slugsIn((entry as { items: Nav }).items)));

const line = ({ title, url, description }: LlmsPage) => `- [${title}](${url})${description ? `: ${oneLine(description)}` : ""}`;

/** Je oberster Gruppe der Seitenleiste ein Abschnitt, Seiten ohne Gruppe unter „Einstieg“, alle übrigen unter „Optional“ */
export const llmsText = ({
  title,
  summary,
  intro,
  lang,
  nav,
  pages,
}: {
  title: string;
  summary: string;
  intro: string;
  lang: string;
  nav: Nav;
  pages: readonly LlmsPage[];
}) => {
  const bySlug = new Map(pages.map((page) => [page.slug, page]));
  const sections = new Map<string, LlmsPage[]>();
  const listed = new Set<string>();
  const add = (section: string, slugs: readonly string[]) => {
    for (const slug of slugs) {
      const page = bySlug.get(slug);
      if (!page || listed.has(slug)) continue;
      listed.add(slug);
      sections.set(section, [...(sections.get(section) ?? []), page]);
    }
  };
  for (const entry of nav) {
    if (Array.isArray(entry)) add(lang === "de" ? "Einstieg" : "Start", [entry[0]]);
    else {
      const { label, items } = entry as { label: string | readonly string[]; items: Nav };
      add(typeof label === "string" ? label : (label[0] ?? ""), slugsIn(items));
    }
  }
  add("Optional", pages.map((page) => page.slug).sort());
  const parts = [...sections].map(([section, entries]) => `## ${section}\n\n${entries.map(line).join("\n")}\n`);
  return [`# ${title}\n`, `> ${oneLine(summary)}\n`, `${intro}\n`, ...parts].join("\n");
};

export const defaultIntro = (lang: string) =>
  lang === "de"
    ? "Jede Seite gibt es auch als Markdown: dieselbe Adresse mit .md statt .html."
    : "Every page is also available as Markdown: the same address with .md instead of .html.";
