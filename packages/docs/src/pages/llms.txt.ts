import type { APIRoute } from "astro";
import { getCollection } from "astro:content";
import { description, llms, nav, title } from "virtual:docs-theme";
import { defaultIntro, llmsText } from "../llms.ts";
import { indexedPages, routes } from "../routes.ts";

export const GET: APIRoute = async () => {
  // Nur die erste Sprache; die Übersetzungen nennt jede Seite in ihrem Kopf
  const entries: { id: string; data: { title: string; description?: string } }[] = await getCollection("docs");
  const own = new Set((await indexedPages()).filter(({ lang }) => lang === routes.root).map(({ id }) => id));
  const pages = entries
    .filter(({ id }) => own.has(id))
    .map(({ id, data }) => {
      const { page } = routes.splitRoute(id);
      return { slug: page, title: data.title, description: data.description ?? "", url: routes.markdownAddress(page, routes.root) };
    });
  const summary = pages.find(({ slug }) => slug === "index")?.description || description;
  const intro = llms?.intro ?? defaultIntro(routes.root);
  return new Response(llmsText({ title, summary, intro, lang: routes.root, nav, pages }));
};
