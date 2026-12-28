import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection } from "astro:content";
import { markdownPage } from "../llms.ts";
import { indexedPages, routes } from "../routes.ts";

type Entry = { id: string; body?: string; data: { title: string; description?: string } };

export const getStaticPaths: GetStaticPaths = async () => {
  const indexed = new Set((await indexedPages()).map(({ id }) => id));
  const entries: Entry[] = await getCollection("docs");
  return entries
    .filter(({ id }) => indexed.has(id))
    .map((entry) => {
      const { page, lang } = routes.splitRoute(entry.id);
      return { params: { page: `${lang === routes.root ? "" : `${lang}/`}${page}` }, props: { entry, page, lang } };
    });
};

export const GET: APIRoute = ({ props }) => {
  const { entry, page, lang } = props as { entry: Entry; page: string; lang: string };
  const { title, description = "" } = entry.data;
  return new Response(markdownPage({ title, description, url: routes.address(page, lang), body: entry.body ?? "" }), {
    headers: { "content-type": "text/markdown; charset=utf-8" },
  });
};
