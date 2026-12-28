/** Eine gebaute Seite lesen und ihre Links den Dateien der Website zuordnen. */
import { siteOf } from "./languages.ts";
import { decodeHtml } from "./text.ts";

export type LinkRules = {
  /** https://example.org, auch mit Unterpfad */
  site: string;
  /** Pfade ab `site`, die erst nach dem Build dazukommen, etwa /demo/ */
  later?: readonly string[];
};

export type Page = {
  path: string;
  ids: Set<string>;
  links: string[];
  /** Adressen, die diese Website selbst sind, auch als ganze Adresse: canonical, hreflang, Vorschaubild, Markdown */
  own: Set<string>;
  html: string;
  lang: string;
  /** Inhalt von <title>, wie er in der Datei steht */
  title: string;
  /** Links im Hauptteil, ohne Kopf, Menü und Fußleiste */
  mainLinks: string[];
  canonical: string;
  redirect: boolean;
  noindex: boolean;
  /** Ersatzseite einer Website ohne öffentliche Adresse; sonst zeigt das canonical */
  fallback: boolean;
  description: string;
  /** Sprache aus hreflang → Datei */
  alternates: Map<string, string>;
  /** Umgezogene Abschnitte dieser Seite: alter Anker → Adresse */
  moved: Record<string, string>;
  /** Die Markdown-Fassung im Kopf */
  markdown: string;
  /** Anker im Text der Seite, ohne die der Oberfläche */
  anchors: Set<string>;
};

const inside = (pathname: string, base: string) => !base || pathname === base || pathname.startsWith(`${base}/`);

/** Ohne öffentliche Adresse steht ein erfundener Ursprung, damit sich Links auflösen lassen */
const rootOf = (site: string) => {
  const { origin, base } = siteOf(site);
  return { origin: origin || "http://local.invalid", base };
};

/** Die Datei hinter einer Adresse der Website; außerhalb davon bleibt es die Adresse, die auf keine Datei passt. */
export const fileOf = (url: URL, site: string) => {
  const { origin, base } = rootOf(site);
  if (url.origin !== origin || !inside(url.pathname, base)) return url.href;
  return decodeURIComponent(url.pathname.slice(base.length))
    .replace(/^\//, "")
    .replace(/(?<=^|\/)$/, "index.html");
};

/** Was im <head> über die Seite steht */
const headReader = (rewriter: HTMLRewriter, page: Page, site: string) => {
  const { origin, base } = rootOf(site);
  const absolute = (href: string | null) => new URL(href ?? "", `${origin}${base}/`);
  const own = (href: string | null) => page.own.add(href ?? "");
  rewriter
    .on("head > title", {
      text(chunk) {
        page.title += chunk.text;
      },
    })
    .on("html", {
      element(element) {
        page.lang = element.getAttribute("lang") ?? "";
      },
    })
    .on("link[rel=canonical]", {
      element(element) {
        page.canonical = fileOf(absolute(element.getAttribute("href")), site);
        own(element.getAttribute("href"));
      },
    })
    .on("link[rel=alternate][hreflang]", {
      element(element) {
        page.alternates.set(element.getAttribute("hreflang") ?? "", fileOf(absolute(element.getAttribute("href")), site));
        own(element.getAttribute("href"));
      },
    })
    .on('link[rel=alternate][type="text/markdown"]', {
      element(element) {
        page.markdown = element.getAttribute("href") ?? "";
        own(page.markdown);
      },
    })
    .on("meta", {
      element(element) {
        const name = element.getAttribute("name");
        const content = element.getAttribute("content") ?? "";
        if (name === "robots") page.noindex ||= content.includes("noindex");
        if (name === "dt-fallback") page.fallback = true;
        if (name === "description") page.description = content;
        // Das Vorschaubild ist kein Link, muss aber genauso als Datei da sein
        if (element.getAttribute("property") === "og:image") {
          page.links.push(content);
          own(content);
        }
        if (element.getAttribute("http-equiv")?.toLowerCase() !== "refresh") return;
        page.redirect = true;
        const target = /url=(.*)$/i.exec(content)?.[1];
        if (target) page.links.push(target.replaceAll("&amp;", "&"));
      },
    });
};

export const parsePage = (path: string, html: string, site: string): Page => {
  const page: Page = {
    path,
    html,
    ids: new Set(),
    links: [],
    own: new Set(),
    lang: "",
    title: "",
    mainLinks: [],
    canonical: "",
    redirect: false,
    noindex: false,
    fallback: false,
    description: "",
    alternates: new Map(),
    markdown: "",
    moved: {},
    anchors: new Set(),
  };
  const rewriter = new HTMLRewriter();
  headReader(rewriter, page, siteOf(site).site);
  rewriter
    .on("script[data-moved]", {
      element(element) {
        page.moved = JSON.parse(decodeHtml(element.getAttribute("data-moved") ?? "{}"));
      },
    })
    .on("main a[href]", {
      element(element) {
        page.mainLinks.push((element.getAttribute("href") ?? "").replaceAll("&amp;", "&"));
      },
    })
    .on(".sl-markdown-content [id]", {
      element(element) {
        page.anchors.add(element.getAttribute("id") ?? "");
      },
    })
    .on("*", {
      element(element) {
        const id = element.getAttribute("id");
        if (id) page.ids.add(id);
        const url = element.getAttribute("href") ?? element.getAttribute("src");
        if (url) page.links.push(url.replaceAll("&amp;", "&"));
        const poster = element.getAttribute("poster");
        if (poster) page.links.push(poster);
        const srcset = element.getAttribute("srcset")?.split(",") ?? [];
        page.links.push(...srcset.map((entry) => entry.trim().split(" ")[0] ?? ""));
      },
    })
    .transform(html);
  // Eine Weiterleitung zeigt mit canonical auf ihr Ziel, das woanders liegen darf
  if (page.redirect) page.own.clear();
  return page;
};

/**
 * Pfad und Anker eines Links auf die eigene Website, sonst nichts. `forgot`: Der Link bleibt auf der Domain, lässt aber
 * den Unterpfad weg. Als ganze Adresse geschrieben ist das eine Nachbarseite, außer sie muss die eigene sein (`own`).
 */
export const target = (from: string, link: string, { site, later = [] }: LinkRules, own = false) => {
  const { origin, base } = rootOf(site);
  const url = new URL(link, `${origin}${base}/${from}`);
  if (url.origin !== origin) return undefined;
  if (!inside(url.pathname, base)) return own || !/^([a-z][a-z+.-]*:)?\/\//i.test(link) ? { forgot: base } : undefined;
  if (later.some((path) => url.pathname.slice(base.length).startsWith(path))) return undefined;
  // #only-light/#only-dark an Bildern sind Schalter für das Thema, keine Anker
  const anchor = decodeURIComponent(url.hash.slice(1)).replace(/^only-(light|dark)$/, "");
  return { path: fileOf(url, site), anchor };
};

export const brokenLinks = (pages: Map<string, Page>, files: Set<string>, rules: LinkRules) =>
  [...pages.values()].flatMap((page) =>
    page.links.flatMap((link) => {
      const to = target(page.path, link, rules, page.own.has(link));
      if (!to) return [];
      if ("forgot" in to) return [`${page.path}: ${link} (ohne den Unterpfad ${to.forgot})`];
      if (!files.has(to.path)) return [`${page.path}: ${link} (Datei fehlt)`];
      const ids = pages.get(to.path)?.ids;
      return to.anchor && !ids?.has(to.anchor) ? [`${page.path}: ${link} (Anker fehlt)`] : [];
    }),
  );
