/** Der Kopf jeder Seite für Suchmaschinen und Link-Vorschauen (WhatsApp, Signal, Mail, LinkedIn). */
import { description, llms, movedAnchors, previewImage, site, structuredData, title } from "virtual:docs-theme";
import { defineRouteMiddleware } from "@astrojs/starlight/route-data";
import { homeScript, languageKey } from "./home-language.ts";
import { isPublic } from "./languages.ts";
import { pageUrl } from "./markdown/links.ts";
import { assertMoved, followMoved, movedTargets } from "./moved.ts";
import { pageNames, redirectPaths, routes, translations } from "./routes.ts";
import { breadcrumbs, website } from "./seo.ts";
import { scriptJson, structured, textIn } from "./text.ts";

type Route = Parameters<Parameters<typeof defineRouteMiddleware>[0]>[0]["locals"]["starlightRoute"];
type Head = Route["head"];
type Entry = Route["sidebar"][number];

const { address, alternates, base, markdownAddress, others, pagePath, root, splitRoute } = routes;

/** Ohne öffentliche Adresse: noindex statt canonical, og:url, hreflang, Sitemap, Vorschaubild und schema.org */
const open = isPublic(site);

const meta = (key: "name" | "property", name: string, content: string): Head[number] => ({ tag: "meta", attrs: { [key]: name, content }, content: "" });

const link = (attrs: Record<string, string>): Head[number] => ({ tag: "link", attrs, content: "" });

/** Ersetzt, was Starlight anders schreibt: Startseite als „/“, Titel und Bild der Link-Vorschau. */
const isReplaced = ({ tag, attrs }: Head[number]) =>
  (tag === "link" && ["canonical", "sitemap", "alternate"].includes(String(attrs?.rel))) ||
  (tag === "meta" && ["og:title", "og:type", "og:url", "og:locale", "og:image"].includes(String(attrs?.property)));

const flatten = (entries: Entry[]): Extract<Entry, { type: "link" }>[] =>
  entries.flatMap((entry) => (entry.type === "link" ? [entry] : flatten(entry.entries)));

/** Die Startseiten heißen überall „/“ und „/de/“, nicht index.html oder de.html. */
const homes = new Map([[`${base}/index.html`, pagePath("index", root)], ...others.map((lang) => [`${base}/${lang}.html`, pagePath("index", lang)] as const)]);
const home = (href: string) => homes.get(href) ?? href;

/** de → de_DE */
const locale = (lang: string) => {
  const { language, region } = new Intl.Locale(lang).maximize();
  return `${language}_${region}`;
};

/** Eine umgezogene Seite: sofort weiter. Ein Anker im alten Link ersetzt den im Ziel. */
const redirectHead = (target: string, url: string, moved: boolean): Head => {
  const go = `const to=${scriptJson(target)};location.replace(location.hash?to.split("#")[0]+location.hash:to)`;
  return [
    meta("name", "robots", "noindex"),
    ...(open ? [link({ rel: "canonical", href: new URL(target, url).href })] : []),
    { tag: "meta", attrs: { "http-equiv": "refresh", content: `0; url=${target}` }, content: "" },
    // Ein umgezogener Abschnitt geht vor (movedHead)
    { tag: "script", attrs: {}, content: moved ? `if(!window.dtMoved){${go}}` : go },
  ];
};

/** Das Skript für umgezogene Abschnitte, nur auf den Seiten, die eines brauchen */
const movedHead = (page: string, lang: string): Head => {
  const anchors = movedAnchors && Object.hasOwn(movedAnchors, page) ? movedAnchors[page] : undefined;
  if (!anchors) return [];
  const targets = movedTargets(anchors, (name) => pagePath(name, lang));
  const content = `(${followMoved.toString()})(JSON.parse(document.currentScript.dataset.moved))`;
  return [{ tag: "script", attrs: { "data-moved": JSON.stringify(targets) }, content }];
};

const jsonLd = (data: object): Head[number] => ({ tag: "script", attrs: { type: "application/ld+json" }, content: scriptJson(data) });

/** X (Twitter) und manche Vorschauen lesen nur ihre eigenen Angaben; was ein Projekt in `head` selbst setzt, bleibt */
const twitter = (head: Head, values: Record<string, string | undefined>): Head =>
  Object.entries(values).flatMap(([name, content]) =>
    content && !head.some(({ attrs }) => attrs?.name === `twitter:${name}`) ? [meta("name", `twitter:${name}`, content)] : [],
  );

/** Nur auf der Startseite der ersten Sprache, früh, damit die falsche nicht aufblitzt (home-language.ts) */
const toOwnLanguage = (head: Head): Head => {
  const paths = Object.fromEntries([root, ...others].map((lang) => [lang, pagePath("index", lang)]));
  const after = head.findLastIndex(({ tag, attrs }) => tag === "meta" && ("charset" in (attrs ?? {}) || attrs?.name === "viewport")) + 1;
  const script = { tag: "script", attrs: {}, content: homeScript({ key: languageKey(base), homes: paths }) } as const;
  return [...head.slice(0, after), script, ...head.slice(after)];
};

/** Eine Weiterleitung in `nav` stünde im Menü und unter „weiter“ */
const assertNoRedirects = async (entries: Entry[], lang: string) => {
  const redirects = await redirectPaths(lang);
  const listed = flatten(entries).find(({ href }) => redirects.has(href));
  if (listed) throw new Error(`nav: ${listed.href} ist eine Weiterleitung und gehört nicht ins Menü`);
};

/** Die Angaben des Projekts, sonst WebSite, sofern es nicht selbst welche in `head` setzt */
const homeData = (route: Route, lang: string, url: string, image: string | undefined) => {
  const given = structuredData?.[lang];
  if (!given && route.head.some(({ attrs }) => attrs?.type === "application/ld+json")) return undefined;
  const fallback = website({ name: title, url, lang, description: route.entry.data.description ?? description });
  return structured(given ?? fallback, image);
};

const subpageData = (route: Route, lang: string) =>
  breadcrumbs({ sidebar: route.sidebar, origin: new URL(site).origin, home: { name: title, url: address("index", lang) } });

export const onRequest = defineRouteMiddleware(async (context) => {
  const route = context.locals.starlightRoute;
  const data = route.entry.data as typeof route.entry.data & { og_title?: string; image?: string; redirect?: string; hideNavigation?: boolean };
  const { page, lang } = splitRoute(route.id);
  const is404 = route.id === "404";
  const isHome = !is404 && page === "index" && !route.isFallback;
  // Wie ein Link der Seite: seite.md → seite.html, und / beginnt unter dem Unterpfad
  const redirect = data.redirect && pageUrl(data.redirect, { base, dir: "", index: false });
  const translated = is404 || redirect ? undefined : (await translations()).get(page);
  // Eine Ersatzseite ist die in der ersten Sprache noch einmal: canonical dorthin, nicht in die Suche
  const textLang = route.isFallback ? root : lang;
  const url = address(page, textLang);
  const picture = data.image ?? (previewImage && textIn(textLang, previewImage));
  const image = open && picture ? `${site}/${picture}` : undefined;
  const own: Head = open ? [link({ rel: "canonical", href: url }), meta("property", "og:url", url)] : [meta("name", "robots", "noindex")];
  // Ohne canonical erkennt check:dist die Ersatzseite nur hieran
  if (!open && route.isFallback) own.push(meta("name", "dt-fallback", "true"));
  if (llms && !route.isFallback) own.push(link({ rel: "alternate", type: "text/markdown", href: markdownAddress(page, lang) }));
  const moved = is404 ? [] : movedHead(page, lang);
  const added: Head = [
    meta("property", "og:type", isHome ? "website" : "article"),
    meta("property", "og:locale", locale(lang)),
    meta("property", "og:title", data.og_title ?? data.title),
    ...(image ? [meta("property", "og:image", image)] : []),
    ...(open ? [link({ rel: "sitemap", href: `${base}/sitemap.xml` })] : []),
    ...moved,
    ...(redirect ? redirectHead(redirect, address(page, lang), moved.length > 0) : is404 ? [meta("name", "robots", "noindex")] : own),
    ...(data.hideNavigation ? [meta("name", "dt-hide-navigation", "true")] : []),
    ...(open && translated && !route.isFallback ? alternates(page, translated).map(([hreflang, href]) => link({ rel: "alternate", hreflang, href })) : []),
    ...twitter(route.head, { title: data.og_title ?? data.title, description: data.description ?? description, image }),
  ];
  if (route.isFallback) {
    // Eine Kopie: den Eintrag teilt sich die Ersatzseite mit der eigentlichen
    route.entry = { ...route.entry, data: { ...route.entry.data, pagefind: false } };
  }
  await assertNoRedirects(route.sidebar, lang);
  if (movedAnchors) assertMoved(movedAnchors, await pageNames());
  route.siteTitleHref = home(route.siteTitleHref);
  [...flatten(route.sidebar), route.pagination.prev, route.pagination.next].forEach((entry) => {
    if (entry) entry.href = home(entry.href);
  });
  const head = [...route.head.filter((entry) => !isReplaced(entry)), ...added];
  // Nach den Adressen oben: Das Menü nennt jetzt auch die Startseite „/“
  const indexed = open && !(is404 || redirect || route.isFallback);
  const found = indexed ? (isHome ? homeData(route, lang, url, image) : subpageData(route, lang)) : undefined;
  if (found) head.push(jsonLd(found));
  const asksLanguage = others.length > 0 && isHome && lang === root && !redirect;
  route.head = asksLanguage ? toOwnLanguage(head) : head;
});
