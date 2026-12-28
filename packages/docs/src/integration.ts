/** Was neben den Seiten in die Website kommt: Dateien aus docs/ (files.ts), kurze Adressen und robots.txt. */
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { docsDirOf } from "./docs-dir.ts";
import { assertPatterns, copyFiles, serveFiles } from "./files.ts";
import { isPublic } from "./languages.ts";
import { addRobots } from "./robots.ts";
import { addShortLinks } from "./short-links.ts";

export const extraFiles = ({
  site,
  files = [],
  shortLinks = false,
  docsDir,
}: {
  site: string;
  files?: readonly string[] | undefined;
  shortLinks?: boolean | undefined;
  docsDir?: string | undefined;
}): AstroIntegration => {
  assertPatterns(files, "files");
  let docs = "";
  return {
    name: "docs-extra-files",
    hooks: {
      "astro:config:setup": ({ config, updateConfig }) => {
        docs = fileURLToPath(new URL(`../${docsDirOf(docsDir)}/`, config.root));
        const base = config.base.replace(/\/$/, "");
        if (!files.length) return;
        updateConfig({
          vite: {
            plugins: [
              {
                name: "docs-files",
                configureServer: (server: { middlewares: { use: (handler: ReturnType<typeof serveFiles>) => void } }) => {
                  server.middlewares.use(serveFiles(docs, base, files));
                },
              },
            ],
          },
        });
      },
      "astro:build:done": async ({ dir }) => {
        const dist = fileURLToPath(dir);
        // Erst die Weiterleitungen der gebauten Seiten, sonst bekämen kopierte HTML-Dateien auch welche
        if (shortLinks) await addShortLinks(dist);
        await copyFiles(docs, dist, files);
        // Zuletzt, damit eine eigene aus public/, `files` oder src/pages/ bleibt
        if (isPublic(site)) await addRobots(dist, site);
      },
    },
  };
};
