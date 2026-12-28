/** Was neben den Seiten in die Website kommt: Dateien aus docs/ (files.ts) und die kurzen Adressen (short-links.ts). */
import { fileURLToPath } from "node:url";
import type { AstroIntegration } from "astro";
import { docsDirOf } from "./docs-dir.ts";
import { assertPatterns, copyFiles, serveFiles } from "./files.ts";
import { addShortLinks } from "./short-links.ts";

export const extraFiles = ({
  files = [],
  shortLinks = false,
  docsDir,
}: {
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
      },
    },
  };
};
