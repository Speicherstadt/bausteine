import { describe, expect, test } from "vitest";
import { pageHints } from "./check-hints.ts";
import { parsePage } from "./check-page.ts";

const site = "https://example.org";
const rules = { site, languages: ["de", "en"] };
const fine = "Eine Beschreibung mit genug Zeichen, damit sie in Suchergebnissen nicht abgeschnitten wirkt.";

type Given = { title?: string; description?: string; main?: string; lang?: string; canonical?: string; head?: string };

const page = (path: string, { title = path, description = `${path}: ${fine}`, main = "", lang = "de", canonical = path, head = "" }: Given = {}) =>
  [
    path,
    parsePage(
      path,
      `<html lang="${lang}"><head><title>${title}</title><meta name="description" content="${description}">
<link rel="canonical" href="${site}/${canonical.replace(/index\.html$/, "")}">${head}</head><body><main>${main}</main></body></html>`,
      site,
    ),
  ] as const;

const hints = (...pages: ReturnType<typeof page>[]) => pageHints(new Map(pages), rules);
const home = (main = '<a href="/a.html">Doku</a>') => page("index.html", { main });

describe("Hinweise zu Titel und Beschreibung", () => {
  test("an den Grenzen noch nichts", () => {
    expect(hints(home(), page("a.html", { title: "x".repeat(60), description: "y".repeat(70) }), page("b.html", { description: "z".repeat(160) }))).toEqual([]);
  });

  test("darüber und darunter, gezählt wie gelesen", () => {
    const long = `${"x".repeat(59)} &amp;`;
    expect(hints(home(), page("a.html", { title: long, description: "y".repeat(69) }), page("b.html", { description: "z".repeat(161) }))).toEqual([
      "a.html: Beschreibung hat 69 Zeichen (70 bis 160)",
      "a.html: Titel hat 61 Zeichen (höchstens 60)",
      "b.html: Beschreibung hat 161 Zeichen (70 bis 160)",
    ]);
  });

  test("doppelt in einer Sprache, nicht zwischen Sprachen, Weiterleitungen und Ersatzseiten", () => {
    const same = { title: "Gleich", description: fine };
    const moved = '<meta http-equiv="refresh" content="0; url=a.html"><meta name="robots" content="noindex">';
    expect(
      hints(
        home(),
        page("a.html", same),
        page("b.html", same),
        page("en/a.html", { ...same, lang: "en" }),
        page("en/b.html", { ...same, canonical: "b.html" }),
        page("old.html", { ...same, head: moved }),
      ),
    ).toEqual(["a.html, b.html: Beschreibung doppelt", "a.html, b.html: Titel doppelt"]);
  });
});

describe("Hinweis zur Startseite", () => {
  const missing = ["index.html: kein Link in die Doku im Hauptteil"];

  test("ohne Link auf eine andere Seite", () => {
    expect(hints(home('<a href="#unten">unten</a> <a href="/">Start</a> <a href="https://example.com/a.html">fremd</a>'), page("a.html"))).toEqual(missing);
  });

  test("nicht, wenn die Website nur die Startseite hat", () => {
    expect(hints(home(""))).toEqual([]);
  });

  test("auch eine Ersatzseite zählt als Doku", () => {
    const translated = page("en/index.html", { lang: "en", main: '<a href="a.html">Docs</a>' });
    expect(hints(home(), translated, page("a.html"), page("en/a.html", { lang: "en", canonical: "a.html" }))).toEqual([]);
  });
});
