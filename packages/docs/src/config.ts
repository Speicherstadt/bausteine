import { rename } from "node:fs/promises";
import { unified } from "@astrojs/markdown-remark";
import starlight from "@astrojs/starlight";
import type { AstroIntegration, AstroUserConfig } from "astro";
import { codeBlocks } from "./code-blocks.ts";
import { docsDirOf } from "./docs-dir.ts";
import { createRoutes, siteOf } from "./languages.ts";
import { rehypeCards } from "./markdown/cards.ts";
import { rehypeHeadingSlugs } from "./markdown/rehype.ts";
import { rehypeTableCode } from "./markdown/table-code.ts";
import { remarkPythonMarkdown } from "./markdown/remark.ts";
import { sidebar } from "./nav.ts";
import type { DocsOptions } from "./options.ts";
import { docsTheme } from "./theme.ts";

/**
 * Die Startseite unter /de/ braucht eine index.html, „file“ schreibt de.html. Steht vor starlight(), damit dessen Suche
 * die neue Adresse kennt.
 */
const languageHomes = (languages: string[]): AstroIntegration => ({
  name: "docs-language-homes",
  hooks: {
    "astro:build:done": async ({ dir }) => {
      await Promise.all(languages.map((lang) => rename(new URL(`${lang}.html`, dir), new URL(`${lang}/index.html`, dir))));
    },
  },
});

const locales = (languages: DocsOptions["languages"]) => {
  const [root = "en", ...others] = Object.keys(languages);
  const locale = (lang: string) => ({ label: languages[lang] ?? lang, lang });
  return { root: locale(root), ...Object.fromEntries(others.map((lang) => [lang, locale(lang)])) };
};

/** Die ganze Konfiguration einer Doku-Website: `export default defineConfig(docsConfig({ … }))` in astro.config.ts */
export const docsConfig = (options: DocsOptions): AstroUserConfig => {
  const { title, description, languages, nav, icons, repo, starlight: more = {} } = options;
  const { anchors, symbols, boxTitles } = options;
  const { site, origin, base } = siteOf(options.site ?? "/");
  const docsDir = docsDirOf(options.docsDir);
  const codes = Object.keys(languages);
  // Bricht früh ab, wenn Adresse oder Kürzel nicht gehen
  const { others } = createRoutes({ site, languages: codes });
  return {
    // Astro will Ursprung und Unterpfad getrennt
    ...(origin ? { site: origin } : {}),
    ...(base ? { base } : {}),
    // mail.html statt mail/: so stimmen die relativen Bildpfade auch auf GitHub
    build: { format: "file" },
    markdown: {
      // Python-Markdown setzt keine typografischen Zeichen, also auch hier keine
      processor: unified({
        smartypants: false,
        remarkPlugins: [[remarkPythonMarkdown, { base, docsDir, languages: codes, symbols, boxTitles }]],
        rehypePlugins: [
          [rehypeHeadingSlugs, { anchors }],
          [rehypeCards, icons],
          // Nach den Karten: Was eine wird, ist keine Tabelle mehr
          rehypeTableCode,
        ],
      }),
    },
    integrations: [
      languageHomes(others),
      starlight({
        titleDelimiter: "-",
        lastUpdated: true,
        ...(repo ? { editLink: { baseUrl: `${repo}/edit/main/website/` }, social: [{ icon: "github" as const, label: "GitHub", href: repo }] } : {}),
        ...more,
        expressiveCode: codeBlocks(more.expressiveCode) ?? {},
        title,
        description,
        defaultLocale: "root",
        locales: locales(languages),
        markdown: { processedDirs: [`../${docsDir}`] },
        sidebar: sidebar(nav, codes),
        plugins: [docsTheme({ ...options, site }), ...(more.plugins ?? [])],
      }),
    ],
  };
};
