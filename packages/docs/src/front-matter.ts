/** Front Matter, wie es die Projekte aus MkDocs Material mitbringen, in das von Starlight übersetzt. */
import { z } from "astro/zod";

/**
 * Wohin eine umgezogene Seite führt: relativ zu ihr, ab der Wurzel oder eine http(s)-Adresse. Das Ziel landet in
 * <script> und Meta-Refresh: kein javascript: oder data:, keine Leerzeichen und Steuerzeichen, die den Anfang verstecken.
 */
export const redirectTarget = z
  .string()
  .min(1)
  .refine((target) => !/[\s\p{Cc}\\]/u.test(target) && (!/^[^/?#]*:/.test(target) || /^https?:\/\//i.test(target)), "nur relative Ziele oder http(s)");

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&nbsp;": " " };

const plain = (heading: string) =>
  heading
    .replace(/\s*\{:?[^{}]*\}\s*$/, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\](\([^)]*\)|\[[^\]]*\])/g, "$1")
    .replace(/<[^>]+>/g, "")
    .replace(/`|\*+|__/g, "")
    .replace(/&[a-z]+;/g, (entity) => ENTITIES[entity] ?? entity)
    .trim();

/** Die erste `# Überschrift` der Datei außerhalb von Front Matter und Codeblöcken, ohne Auszeichnung */
export const firstHeading = (source: string) => {
  // Im Front Matter ist `#` ein Kommentar
  const body = source.replace(/^---\r?\n[\s\S]*?\n---\r?\n/, "");
  const text = body.replace(/^ *(`{3,}|~{3,})[\s\S]*?^ *\1 *$/gm, "");
  const heading = /^# +(.+)$/m.exec(text)?.[1];
  return heading ? plain(heading) || undefined : undefined;
};

/**
 * `weiterleitung` (Alias von `redirect`), `search: { exclude: true }`, `hide: [navigation, toc]`. `title` ist der Name
 * aus der Seitenleiste; ohne ihn zählt die erste H1, die allein auf der Seite steht (PageTitle.astro).
 */
export const adaptFrontMatter = (data: Readonly<Record<string, unknown>>, { title, body }: { title: string | undefined; body: string }) => {
  const { hide, search, weiterleitung, template, redirect = weiterleitung, ...rest } = data;
  const hidden = Array.isArray(hide) ? hide : [];
  const name = rest.title ?? title ?? firstHeading(body);
  return {
    ...rest,
    ...(name === undefined ? {} : { title: name }),
    // MkDocs nennt hier eine eigene HTML-Vorlage, die es nicht mehr gibt
    ...(template === "doc" || template === "splash" ? { template } : {}),
    ...(hidden.includes("toc") ? { tableOfContents: false } : {}),
    ...(hidden.includes("navigation") ? { hideNavigation: true } : {}),
    ...((search as { exclude?: unknown } | undefined)?.exclude === true ? { pagefind: false } : {}),
    ...(redirect === undefined ? {} : { redirect, pagefind: false }),
  };
};
