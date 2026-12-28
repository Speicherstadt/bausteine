/** Für src/content.config.ts eines Projekts. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { docsSchema } from "@astrojs/starlight/schema";
import { glob, type Loader } from "astro/loaders";
import { z } from "astro/zod";
import { docsDirOf } from "./docs-dir.ts";
import { adaptFrontMatter, redirectTarget } from "./front-matter.ts";
import { lastCommit } from "./git.ts";

/**
 * Die Seite behält den Namen ihrer Datei wie in MkDocs: Astro machte aus „Stand-1.2.md“ sonst „stand-12“, und geteilte
 * Links gingen ins Leere. adr/index.md heißt adr.
 */
export const pageId = ({ entry, data }: { entry: string; data: Record<string, unknown> }) =>
  typeof data.slug === "string" ? data.slug : entry.replace(/\.md$/, "").replace(/\/index$/, "");

/**
 * Die Markdown-Dateien aus docs/ (Übersetzungen in docs/<kürzel>/), wie sie auf GitHub liegen. Was Starlight im Front
 * Matter braucht und dort nicht steht, kommt beim Laden dazu: der Titel aus der Seitenleiste und das Datum der letzten
 * Änderung (Starlights eigene Suche kennt nur Dateien unter src/content/docs).
 */
export const docsLoader = ({ titles, pattern, docsDir }: { titles: ReadonlyMap<string, string>; pattern: string | string[]; docsDir?: string }): Loader => {
  const files = glob({ base: `../${docsDirOf(docsDir)}`, pattern, generateId: pageId });
  return {
    name: "docs",
    load: (context) =>
      files.load({
        ...context,
        parseData: (entry) => {
          const file = resolve(fileURLToPath(context.config.root), entry.filePath ?? "");
          const body = readFileSync(file, "utf-8");
          const data = adaptFrontMatter(entry.data as Record<string, unknown>, { title: titles.get(entry.id), body });
          return context.parseData({ ...entry, data: { ...data, lastUpdated: lastCommit(file) } as unknown as typeof entry.data });
        },
      }),
  };
};

/** Starlights Front Matter und unsere Felder; jede Seite hat ihre eigene Beschreibung, sonst scheitert der Build */
export const pageSchema = docsSchema({
  extend: z.object({
    description: z.string(),
    og_title: z.string().optional(),
    image: z.string().optional(),
    redirect: redirectTarget.optional(),
    hideNavigation: z.boolean().optional(),
  }),
});
