/** Für src/content.config.ts eines Projekts. */
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { docsSchema } from "@astrojs/starlight/schema";
import { glob, type Loader } from "astro/loaders";
import { z } from "astro/zod";

/** Datum des letzten Commits der Datei; ohne Commit (neue Seite beim Schreiben) keines. */
const lastCommit = (file: string): Date | false => {
  const git = spawnSync("git", ["log", "-1", "--format=%cI", "--", file], {
    cwd: resolve(file, ".."),
    encoding: "utf-8",
  });
  if (git.status !== 0) throw new Error(`git log ${file}: ${git.stderr}`);
  return git.stdout.trim() ? new Date(git.stdout.trim()) : false;
};

/**
 * Die Markdown-Dateien aus docs/ (Übersetzungen in docs/<kürzel>/), wie sie auf GitHub liegen. Was Starlight im Front
 * Matter braucht und dort nicht steht, kommt beim Laden dazu: der Titel aus der Seitenleiste und das Datum der letzten
 * Änderung (Starlights eigene Suche kennt nur Dateien unter src/content/docs).
 */
export const docsLoader = ({ titles, pattern }: { titles: ReadonlyMap<string, string>; pattern: string | string[] }): Loader => {
  const files = glob({ base: "../docs", pattern });
  return {
    name: "docs",
    load: (context) =>
      files.load({
        ...context,
        parseData: (entry) => {
          const file = resolve(fileURLToPath(context.config.root), entry.filePath ?? "");
          const { hide, ...data } = entry.data as Record<string, unknown> & { hide?: string[] };
          return context.parseData({
            ...entry,
            data: {
              title: titles.get(entry.id),
              ...data,
              ...(hide?.includes("toc") ? { tableOfContents: false } : {}),
              lastUpdated: lastCommit(file),
            } as unknown as typeof entry.data,
          });
        },
      }),
  };
};

/** Starlights Front Matter und unsere Felder; jede Seite hat ihre eigene Beschreibung, sonst scheitert der Build */
export const pageSchema = docsSchema({
  extend: z.object({ description: z.string(), og_title: z.string().optional(), image: z.string().optional() }),
});
