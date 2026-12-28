import type { APIRoute } from "astro";
import { lastmod as dated } from "virtual:docs-theme";
import { indexedPages, routes, translations } from "../routes.ts";

const link = ([lang, href]: readonly [string, string]) => `<xhtml:link rel="alternate" hreflang="${lang}" href="${href}"/>`;

export const GET: APIRoute = async () => {
  const translated = await translations();
  const urls = (await indexedPages())
    .map(({ page, lang, updated }) => {
      const others = translated.get(page);
      const links = others ? routes.alternates(page, others).map(link).join("") : "";
      const lastmod = dated && updated ? `<lastmod>${updated.toISOString()}</lastmod>` : "";
      return `  <url><loc>${routes.address(page, lang)}</loc>${lastmod}${links}</url>`;
    })
    .sort();
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${urls.join("\n")}
</urlset>
`);
};
