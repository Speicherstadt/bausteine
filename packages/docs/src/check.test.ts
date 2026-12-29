import { describe, expect, test } from "vitest";
import { brokenLinks, FOREIGN, languageProblems, parsePage, sitemapProblems, type Page, type Rules } from "./check.ts";

const SITE = "https://example.com";
const RULES: Rules = { site: SITE, languages: ["en", "de"], later: ["/demo/"], picturesPerLanguage: true };
const parse = (path: string, html: string) => parsePage(path, html, SITE);
const languageErrors = (pages: Map<string, Page>, rules = RULES) => languageProblems(pages, rules);
const address = (path: string) => `${SITE}/${path.replace(/index\.html$/, "")}`;
const alternates = (en: string, de: string) =>
  [
    ["en", en],
    ["de", de],
    ["x-default", en],
  ]
    .map(([lang, path]) => `<link rel="alternate" hreflang="${lang}" href="${address(path ?? "")}">`)
    .join("");
const built = (path: string, { lang = "en", canonical = path, head = "", ids = ["a"] } = {}) =>
  parse(
    path,
    `<html lang="${lang}"><head><link rel="canonical" href="${address(canonical)}">${head}</head>
     <body><div id="chrome-${lang}"></div><div class="sl-markdown-content">${ids.map((id) => `<h2 id="${id}">x</h2>`).join("")}</div></body></html>`,
  );
const pair = alternates("a.html", "de/a.html");
const byPath = (...pages: ReturnType<typeof parsePage>[]) => new Map(pages.map((page) => [page.path, page]));
const english = built("a.html", { head: pair });
const german = built("de/a.html", { lang: "de", head: pair });

test("meldet fehlende Dateien und Anker, nicht Fremdes und die Demo", () => {
  const page = parse(
    "en/a.html",
    `<h2 id="da"></h2>
     <a href="#da"></a><a href="../b.html#weg"></a><a href="/c.html"></a>
     <a href="https://example.com/demo/"></a><a href="https://example.org/x"></a>
     <img src="/i.png#only-dark">`,
  );
  const files = new Set(["en/a.html", "b.html", "i.png"]);
  const pages = new Map([
    [page.path, page],
    ["b.html", parse("b.html", "")],
  ]);
  expect(brokenLinks(pages, files, RULES)).toEqual(["en/a.html: ../b.html#weg (Anker fehlt)", "en/a.html: /c.html (Datei fehlt)"]);
});

test("das Vorschaubild (og:image) muss als Datei vorhanden sein", () => {
  const page = parse("de/a.html", `<meta property="og:image" content="${SITE}/screenshots/de/mail.png">`);
  expect(brokenLinks(byPath(page), new Set(["de/a.html"]), RULES)).toEqual([`de/a.html: ${SITE}/screenshots/de/mail.png (Datei fehlt)`]);
});

test.each([
  "<script src=https://unpkg.com/x.js></script>",
  '<SCRIPT SRC="HTTPS://UNPKG.COM/x.js"></SCRIPT>',
  '<script src = "https://cdn.jsdelivr.net/npm/x"></script>',
  '<img srcset="a.png 1x, https://cdn.jsdelivr.net/b.png 2x">',
  '<video poster="//unpkg.com/a.png">',
  "a{background:URL( //fonts.gstatic.com/a.png )}",
])("Angriff: %s bleibt nicht unbemerkt", (source) => {
  expect(FOREIGN.test(source)).toBe(true);
});

test("erkennt fremde Schriften, auch als @import", () => {
  expect(FOREIGN.test('@import "https://fonts.googleapis.com/css2?family=Inter";')).toBe(true);
  expect(FOREIGN.test("src:url(https://fonts.gstatic.com/a.woff2)")).toBe(true);
  expect(FOREIGN.test('<a href="https://github.com/x">')).toBe(false);
});

test("Verzeichnisadressen meinen die index.html darin", () => {
  const home = parse("de/index.html", "");
  const page = parse("a.html", '<a href="/de/"></a><a href="/"></a><a href="/fr/"></a>');
  expect(brokenLinks(byPath(page, home), new Set(["de/index.html", "index.html"]), RULES)).toEqual(["a.html: /fr/ (Datei fehlt)"]);
});

test("ein übersetztes Paar und eine Ersatzseite ohne hreflang sind in Ordnung", () => {
  const fallback = built("de/b.html", { lang: "de", canonical: "b.html" });
  expect(languageErrors(byPath(english, german, built("b.html"), fallback))).toEqual([]);
});

test("lang passt zum Pfad", () => {
  expect(languageErrors(byPath(built("b.html", { lang: "de" })))).toEqual(['b.html: lang="de" statt "en"']);
});

test("hreflang fehlt auf einer Seite des Paars", () => {
  expect(languageErrors(byPath(built("a.html"), german))).toEqual(["de/a.html: hreflang nicht wechselseitig mit a.html"]);
  expect(languageErrors(byPath(english, built("de/a.html", { lang: "de" })))).toEqual([
    "a.html: hreflang nicht wechselseitig mit de/a.html",
    "de/a.html: hreflang fehlt",
  ]);
});

test("eine Ersatzseite hat kein hreflang", () => {
  const fallback = built("de/a.html", { lang: "de", canonical: "a.html", head: pair });
  expect(languageErrors(byPath(built("a.html"), fallback))).toEqual([
    "de/a.html: hreflang nicht wechselseitig mit a.html",
    "de/a.html: hreflang auf einer nicht übersetzten Seite",
  ]);
});

test("eine Ersatzseite steht nicht im Suchindex", () => {
  const fallback = built("de/b.html", { lang: "de", canonical: "b.html" });
  const html = fallback.html.replace("<body>", "<body data-pagefind-body>");
  const indexed = parse("de/b.html", html);
  expect(languageErrors(byPath(built("b.html"), indexed))).toEqual(["de/b.html: Ersatzseite steht im Suchindex"]);
});

test("eine deutsche Seite braucht ihr englisches Gegenstück mit gleichen Ankern", () => {
  expect(languageErrors(byPath(german))).toEqual(["de/a.html: hreflang nicht wechselseitig mit a.html", "de/a.html: a.html fehlt"]);
  const stale = built("de/a.html", { lang: "de", head: pair, ids: ["alt"] });
  expect(languageErrors(byPath(english, stale))).toEqual(["de/a.html: Anker anders als in a.html (nur dort: a; nur hier: alt)"]);
});

test("die Sitemap nennt die eigenständigen Seiten mit ihrem hreflang", () => {
  const link = (lang: string, path: string) => `<xhtml:link rel="alternate" hreflang="${lang}" href="${address(path)}"/>`;
  const links = link("en", "a.html") + link("de", "de/a.html") + link("x-default", "a.html");
  const url = (path: string, inner = "") => `<url><loc>${address(path)}</loc>${inner}</url>`;
  const fallback = built("de/b.html", { lang: "de", canonical: "b.html" });
  const pages = byPath(english, german, built("b.html"), fallback);
  const good = url("a.html", links) + url("de/a.html", links) + url("b.html");
  expect(sitemapProblems(good, pages, SITE)).toEqual([]);
  expect(sitemapProblems(url("a.html") + url("de/b.html") + url("b.html"), pages, SITE)).toEqual([
    "sitemap.xml: a.html mit anderem hreflang als die Seite",
    "sitemap.xml: de/b.html gehört nicht hinein",
    "sitemap.xml: de/a.html fehlt",
  ]);
});

test("eine deutsche Seite zeigt keine englischen Bilder", () => {
  const shows = (body: string) => {
    const html = german.html.replace("</body>", `${body}</body>`);
    return languageErrors(byPath(english, parse("de/a.html", html)));
  };
  expect(
    shows(
      `<img data-original="/screenshots/de/mail.png">
       <img src="https://example.org/screenshots/comments-light.png">`,
    ),
  ).toEqual([]);
  expect(shows('<img data-original="/screenshots/mail.png">')).toEqual(["de/a.html: Bild nicht auf de: /screenshots/mail.png"]);
  expect(shows('<img src="/assets/screenshots/de/mail.png">')).toEqual([]);
  expect(shows('<img src="/assets/screenshots/mail.png">')).toEqual(["de/a.html: Bild nicht auf de: /assets/screenshots/mail.png"]);
  expect(shows(`<meta property="og:image" content="${SITE}/screenshots/mail.png">`)).toEqual(["de/a.html: Bild nicht auf de: /screenshots/mail.png"]);
});

test("mit einer Sprache liegt alles ohne Präfix", () => {
  const rules: Rules = { site: SITE, languages: ["de"] };
  const page = built("a.html", { lang: "de" });
  expect(languageErrors(byPath(page), rules)).toEqual([]);
  expect(languageErrors(byPath(built("a.html")), rules)).toEqual(['a.html: lang="en" statt "de"']);
});

test("mit drei Sprachen nennt hreflang jede vorhandene Fassung", () => {
  const rules: Rules = { site: SITE, languages: ["en", "de", "fr"] };
  const head = `${pair}<link rel="alternate" hreflang="fr" href="${SITE}/fr/a.html">`;
  const pages = byPath(built("a.html", { head }), built("de/a.html", { lang: "de", head }), built("fr/a.html", { lang: "fr", head }));
  expect(languageErrors(pages, rules)).toEqual([]);
  expect(languageErrors(byPath(...pages.values(), built("de/a.html", { lang: "de", head: pair })), rules)).toContain(
    "a.html: hreflang nicht wechselseitig mit de/a.html",
  );
});

describe("unter einem Unterpfad", () => {
  const rules: Rules = { site: "https://example.org/projekt/", languages: ["de"] };
  const files = new Set(["a.html", "b.html", "i.png", "demo.html"]);
  const links = (html: string) => {
    const page = parsePage("a.html", html, rules.site);
    return brokenLinks(new Map([[page.path, page]]), files, { ...rules, later: ["/demo/"] });
  };

  test("Links mit ihm, relative Links und Nachbarn auf derselben Domain sind in Ordnung", () => {
    expect(
      links(`<a href="/projekt/b.html"></a><a href="b.html"></a><a href="/projekt/"></a><a href="/projekt"></a>
             <a href="https://example.org/partner/"></a><a href="//example.org/"></a><a href="/projekt/demo/"></a>`),
    ).toEqual(["a.html: /projekt/ (Datei fehlt)", "a.html: /projekt (Datei fehlt)"]);
  });

  test("erkennt einen Link, der den Unterpfad vergisst", () => {
    expect(links('<a href="/b.html"></a><img src="/i.png"><a href="../b.html"></a><img srcset="/i.png 2x">')).toEqual([
      "a.html: /b.html (ohne den Unterpfad /projekt)",
      "a.html: /i.png (ohne den Unterpfad /projekt)",
      "a.html: ../b.html (ohne den Unterpfad /projekt)",
      "a.html: /i.png (ohne den Unterpfad /projekt)",
    ]);
  });

  test("Vorschaubild und canonical brauchen ihn auch als ganze Adresse", () => {
    expect(links('<meta property="og:image" content="https://example.org/i.png"><link rel="canonical" href="https://example.org/a.html">')).toEqual([
      "a.html: https://example.org/i.png (ohne den Unterpfad /projekt)",
      "a.html: https://example.org/a.html (ohne den Unterpfad /projekt)",
    ]);
  });
});

test("das Ziel einer Weiterleitung muss es samt Anker geben", () => {
  const moved = parse("alt.html", '<meta http-equiv="refresh" content="0; url=b.html#weg">');
  const pages = byPath(moved, parse("b.html", ""));
  expect(brokenLinks(pages, new Set(["alt.html", "b.html"]), RULES)).toEqual(["alt.html: b.html#weg (Anker fehlt)"]);
});

test("eine Weiterleitung oder eine Seite mit noindex gehört nicht in die Sitemap", () => {
  const moved = built("alt.html", { head: '<meta http-equiv="refresh" content="0; url=a.html">' });
  const hidden = built("versteckt.html", { head: '<meta name="robots" content="noindex">' });
  const xml = `<url><loc>${address("alt.html")}</loc></url><url><loc>${address("versteckt.html")}</loc></url>`;
  expect(sitemapProblems(xml, byPath(moved, hidden), SITE)).toEqual([
    "sitemap.xml: alt.html gehört nicht hinein",
    "sitemap.xml: versteckt.html gehört nicht hinein",
  ]);
});

test("auch das Standbild eines Videos muss da sein", () => {
  const page = parse("a.html", '<video src="v.mp4" poster="p.png"></video>');
  expect(brokenLinks(byPath(page), new Set(["a.html", "v.mp4"]), RULES)).toEqual(["a.html: p.png (Datei fehlt)"]);
});
