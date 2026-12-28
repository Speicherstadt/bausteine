/** Der Kopf jeder Seite für Suchmaschinen und Link-Vorschauen (WhatsApp, Signal, Mail, LinkedIn). */
import { previewImage, site, structuredData } from "virtual:docs-theme";
import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import { routes, translations } from "./routes.ts";
import { scriptJson, textIn } from "./text.ts";

type Route = Parameters<Parameters<typeof defineRouteMiddleware>[0]>[0]["locals"]["starlightRoute"];
type Head = Route["head"];
type Entry = Route["sidebar"][number];

const { address, alternates, others, pagePath, root, splitRoute } = routes;

const meta = (key: "name" | "property", name: string, content: string): Head[number] => ({ tag: "meta", attrs: { [key]: name, content }, content: "" });

const link = (attrs: Record<string, string>): Head[number] => ({ tag: "link", attrs, content: "" });

/** Ersetzt, was Starlight anders schreibt: Startseite als „/“, Titel und Bild der Link-Vorschau. */
const isReplaced = ({ tag, attrs }: Head[number]) =>
  (tag === "link" && ["canonical", "sitemap", "alternate"].includes(String(attrs?.rel))) ||
  (tag === "meta" && ["og:title", "og:type", "og:url", "og:locale", "og:image"].includes(String(attrs?.property)));

const flatten = (entries: Entry[]): Extract<Entry, { type: "link" }>[] =>
  entries.flatMap((entry) => (entry.type === "link" ? [entry] : flatten(entry.entries)));

/** Die Startseiten heißen überall „/“ und „/de/“, nicht index.html oder de.html. */
const homes = new Map([["/index.html", pagePath("index", root)], ...others.map((lang) => [`/${lang}.html`, pagePath("index", lang)] as const)]);
const home = (href: string) => homes.get(href) ?? href;

/** de → de_DE */
const locale = (lang: string) => {
  const { language, region } = new Intl.Locale(lang).maximize();
  return `${language}_${region}`;
};

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute;
  const data = route.entry.data as typeof route.entry.data & { og_title?: string; image?: string };
  const { page, lang } = splitRoute(route.id);
  const is404 = route.id === "404";
  const isHome = !is404 && page === "index" && !route.isFallback;
  const translated = is404 ? undefined : (await translations()).get(page);
  // Eine Ersatzseite ist die in der ersten Sprache noch einmal: canonical dorthin, nicht in die Suche
  const textLang = route.isFallback ? root : lang;
  const url = address(page, textLang);
  const picture = data.image ?? (previewImage && textIn(textLang, previewImage));
  const image = picture && `${site}/${picture}`;
  const added: Head = [
    meta("property", "og:type", isHome ? "website" : "article"),
    meta("property", "og:locale", locale(lang)),
    meta("property", "og:title", data.og_title ?? data.title),
    ...(image ? [meta("property", "og:image", image)] : []),
    link({ rel: "sitemap", href: "/sitemap.xml" }),
    ...(is404 ? [meta("name", "robots", "noindex")] : [link({ rel: "canonical", href: url }), meta("property", "og:url", url)]),
    ...(translated && !route.isFallback ? alternates(page, translated).map(([hreflang, href]) => link({ rel: "alternate", hreflang, href })) : []),
    ...(isHome && structuredData?.[lang]
      ? [{ tag: "script", attrs: { type: "application/ld+json" }, content: scriptJson({ ...structuredData[lang], image }) } as const]
      : []),
  ];
  if (route.isFallback) {
    // Eine Kopie: den Eintrag teilt sich die Ersatzseite mit der eigentlichen
    route.entry = { ...route.entry, data: { ...route.entry.data, pagefind: false } };
  }
  route.siteTitleHref = home(route.siteTitleHref);
  [...flatten(route.sidebar), route.pagination.prev, route.pagination.next].forEach((entry) => {
    if (entry) entry.href = home(entry.href);
  });
  route.head = [...route.head.filter((entry) => !isReplaced(entry)), ...added];
});
