/** Das gemeinsame Aussehen und der Kopf der Seiten als Starlight-Plugin. */
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { StarlightPlugin } from "@astrojs/starlight/types";
import { accentStyle } from "./accent.ts";
import { docsDirOf } from "./docs-dir.ts";
import { assertPatterns } from "./files.ts";
import { isShallow } from "./git.ts";
import { extraFiles } from "./integration.ts";
import { isPublic } from "./languages.ts";
import type { DocsOptions } from "./options.ts";
import { type RepoStats, repoStats } from "./repo-stats.ts";

/** Ab hier passt der Name am Handy nicht mehr in eine Zeile: Dann darf er in zwei stehen (styles/menu.css) */
const LONG_TITLE = 16;

const file = (path: string) => fileURLToPath(new URL(path, import.meta.url));

// Nicht import.meta.resolve: Vite, das astro.config.ts lädt, kennt es nicht
const installed = createRequire(import.meta.url).resolve;

/** Gibt den Bausteinen (components/, route-data.ts) die Angaben des Projekts und seine Bilder. */
const modules = (options: DocsOptions, stats: RepoStats | undefined, root: URL): Record<string, string> => {
  const {
    site,
    title,
    description,
    nav,
    version,
    footer,
    previewImage,
    structuredData,
    docsLink: docsPage,
    movedAnchors,
    pictures = "screenshots/**/*.png",
  } = options;
  const llms = options.llms === true ? {} : options.llms || undefined;
  const values = {
    site,
    title,
    description,
    nav,
    llms,
    languages: Object.keys(options.languages),
    version,
    footer,
    stats,
    previewImage,
    structuredData,
    docsPage,
    movedAnchors,
  };
  const docsDir = docsDirOf(options.docsDir);
  // Falsche Daten sind für Suchmaschinen schlechter als keine; unter der Seite bleiben sie (check verlangt sie)
  const lastmod = !isShallow(fileURLToPath(new URL(`../${docsDir}/`, root)));
  const patterns = [pictures].flat();
  assertPatterns(patterns, "pictures");
  return {
    "virtual:docs-theme": Object.entries({ ...values, lastmod })
      .map(([name, value]) => `export const ${name} = ${JSON.stringify(value)};`)
      .join("\n"),
    // Schlüssel wie /../docs/screenshots/mail.png; die Adresse auf der Website beginnt hinter docs
    "virtual:docs-theme/pictures": `const files = import.meta.glob(${JSON.stringify(patterns.map((pattern) => `/../${docsDir}/${pattern}`))}, { eager: true });
export const pictures = new Map(Object.entries(files).map(([file, image]) => [file.slice(${`/../${docsDir}`.length}), image.default]));`,
  };
};

const optionsPlugin = (sources: Record<string, string>) => ({
  name: "docs-theme-options",
  resolveId: (id: string) => (id in sources ? `\0${id}` : undefined),
  load: (id: string) => sources[id.replace(/^\0/, "")],
});

export const docsTheme = (options: DocsOptions & { site: string }): StarlightPlugin => ({
  name: "docs-theme",
  hooks: {
    "config:setup": async ({ config, updateConfig, addIntegration, addRouteMiddleware }) => {
      const { accent } = options;
      const stats = await repoStats(config.social?.find(({ icon }) => icon === "github")?.href);
      addIntegration({
        name: "docs-theme-options",
        hooks: {
          "astro:config:setup": ({ config: astro, injectRoute, updateConfig: updateAstro }) => {
            if (isPublic(options.site)) injectRoute({ pattern: "/sitemap.xml", entrypoint: file("./pages/sitemap.xml.ts") });
            if (options.llms) {
              injectRoute({ pattern: "/llms.txt", entrypoint: file("./pages/llms.txt.ts") });
              injectRoute({ pattern: "/[...page].md", entrypoint: file("./pages/markdown.ts") });
            }
            updateAstro({
              vite: {
                plugins: [optionsPlugin(modules(options, stats, astro.root))],
                ssr: { noExternal: ["@speicherstadt/docs"] },
                // Nur für `astro dev`: Mermaid braucht Vites Umwandlung, die Bilder und das Logo liegen neben website/
                optimizeDeps: { include: ["@speicherstadt/docs > mermaid"] },
                server: { fs: { allow: [".", `../${docsDirOf(options.docsDir)}`] } },
              },
            });
          },
        },
      });
      addIntegration(extraFiles(options));
      // Steht an der Stelle von @astrojs/sitemap, das Starlight sonst selbst einbindet: Die Adresse ist /sitemap.xml
      addIntegration({ name: "@astrojs/sitemap", hooks: {} });
      addRouteMiddleware({ entrypoint: file("./route-data.ts") });
      updateConfig({
        customCss: [
          installed("@fontsource-variable/geist/index.css"),
          installed("@fontsource-variable/geist-mono/index.css"),
          ...["tokens", "layout", "navigation", "menu", "docs-link", "content", "tabs", "showcase", "footer", "gallery"].map((name) =>
            file(`./styles/${name}.css`),
          ),
          ...(config.customCss ?? []),
        ],
        head: [
          ...(config.head ?? []),
          {
            tag: "style",
            content: accentStyle(accent),
          },
          ...(options.title.length > LONG_TITLE ? [{ tag: "meta" as const, attrs: { name: "dt-long-title", content: "true" } }] : []),
          // Hier statt in der CSS-Datei: Kommt die später an, bricht der Browser das Überblenden mit
          // einem Fehler in der Konsole ab
          {
            tag: "style",
            content: "@media (prefers-reduced-motion:no-preference){@view-transition{navigation:auto}}",
          },
        ],
        components: {
          SocialIcons: file("./components/RepoLink.astro"),
          PageFrame: file("./components/PageFrame.astro"),
          Sidebar: file("./components/Sidebar.astro"),
          ThemeSelect: file("./components/ThemeSelect.astro"),
          MobileMenuFooter: file("./components/MobileMenuFooter.astro"),
          Footer: file("./components/Footer.astro"),
          LanguageSelect: file("./components/LanguageSelect.astro"),
          MarkdownContent: file("./components/MarkdownContent.astro"),
          PageTitle: file("./components/PageTitle.astro"),
          ...config.components,
        },
      });
    },
  },
});
