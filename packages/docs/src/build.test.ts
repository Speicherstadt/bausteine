import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { check, type Rules } from "./check.ts";

const packageDir = join(import.meta.dirname, "..");
const example = join(packageDir, "example/website");
const bilingual = join(packageDir, "test/two-languages/website");
const page = (website: string, name: string) => readFileSync(join(website, "dist", name), "utf-8");

const build = (website: string) =>
  promisify(execFile)(process.execPath, ["--bun", join(packageDir, "node_modules/.bin/astro"), "build", "--force"], {
    cwd: website,
    // Nicht die ganze Umgebung: Im Release-Job stünde ein Token darin
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ASTRO_TELEMETRY_DISABLED: "1", NODE_ENV: "production" },
  });

beforeAll(() => Promise.all([example, bilingual].map(build)), 90_000);

describe("example/, eine Sprache", () => {
  const rules = { site: "https://example.org", languages: ["de"], everywhere: ["Impressum"] };

  test("die Prüfung findet nichts", async () => {
    expect(await check(join(example, "dist"), rules)).toEqual([]);
  });

  test("mit einer Sprache gibt es weder Auswahl noch hreflang", () => {
    expect(page(example, "index.html")).toContain('<html lang="de"');
    expect(page(example, "index.html")).not.toMatch(/hreflang=|class="[^"]*dt-language/);
  });

  test("Angriff: </script> in den Angaben für Suchmaschinen beendet das Skript nicht", () => {
    expect(page(example, "index.html")).toContain("\\u003c/script>\\u003cscript>alert(1)");
    expect(page(example, "index.html")).not.toContain("<script>alert(1)");
  });

  test("Bilder kommen als WebP, die Tabelle als Karten", () => {
    expect(page(example, "index.html")).toMatch(/<img[^>]*srcset="[^"]*\.webp/);
    expect(page(example, "index.html")).toContain('class="dt-cards"');
  });

  test("der Kopf verweist auf das Repository", () => {
    expect(page(example, "index.html")).toMatch(/<a[^>]*href="https:\/\/github\.com\/example\/beispiel"[^>]*class="dt-repo/);
  });

  test("Kästen, Aufklappen und Diagramme aus dem Markdown", () => {
    const html = page(example, "anleitung.html");
    expect(html).toContain("starlight-aside--caution");
    expect(html).toContain("<summary>Wie geht das?</summary>");
    expect(html).toContain('<pre class="mermaid not-content">');
  });
});

describe("test/two-languages/, eine Seite nicht übersetzt", () => {
  const rules: Rules = { site: "https://example.org", languages: ["en", "de"] };
  const temporary: string[] = [];
  afterAll(() => {
    for (const dir of temporary) rmSync(dir, { recursive: true });
  });

  /** Die Prüfung an einer Kopie, in der eine Datei geändert ist */
  const checkWith = async (file: string, change: (html: string) => string, more: Partial<Rules> = {}) => {
    const dist = mkdtempSync(join(tmpdir(), "docs-"));
    temporary.push(dist);
    cpSync(join(bilingual, "dist"), dist, { recursive: true });
    writeFileSync(join(dist, file), change(page(bilingual, file)));
    return check(dist, { ...rules, ...more });
  };

  test("die Prüfung findet nichts", async () => {
    expect(await check(join(bilingual, "dist"), rules)).toEqual([]);
  });

  test("die deutsche Startseite liegt unter /de/ und heißt wie in der Seitenleiste", () => {
    expect(page(bilingual, "de/index.html")).toContain("<title>Startseite - Example</title>");
    expect(page(bilingual, "de/index.html")).toContain('hreflang="en" href="https://example.org/"');
    expect(page(bilingual, "de/index.html")).toMatch(/class="[^"]*dt-language/);
  });

  test("die Ersatzseite verweist auf das Original und steht nicht im Suchindex", () => {
    const html = page(bilingual, "de/only-english.html");
    expect(html).toContain('<link rel="canonical" href="https://example.org/only-english.html"');
    expect(html).not.toMatch(/data-pagefind-body|hreflang=/);
  });

  test("Bilder aus einem eigenen Ordner kommen als WebP in mehreren Breiten", () => {
    expect(page(bilingual, "de/index.html")).toMatch(/<img[^>]*data-original="\/pictures\/a\.png"/);
    expect(page(bilingual, "index.html")).toMatch(/<img[^>]*srcset="[^"]*\.webp/);
  });

  test.each<[string, string, (html: string) => string, string]>([
    ["einen zweiten Titel", "index.html", (html) => html.replace("</head>", "<title>x</title></head>"), "nicht genau ein <title>"],
    ["noindex", "index.html", (html) => html.replace("</head>", '<meta name="robots" content="noindex"></head>'), "noindex falsch"],
    ["ein fehlendes Vorschaubild", "index.html", (html) => html.replace(/<meta property="og:image"[^>]*>/, ""), "og:image fehlt"],
    ["ein spätes Bild oben", "index.html", (html) => html.replace("</main>", '<img class="showcase-cover" loading="lazy"></main>'), "erst verzögert"],
    ["ein fehlendes Datum", "index.html", (html) => html.replaceAll("<time datetime=", "<time "), "Datum fehlt"],
    ["fremde Schriften", "index.html", (html) => html.replace("</head>", "<style>@import 'https://fonts.googleapis.com/x'</style></head>"), "fremde Quelle"],
    ["eine Startseite ohne canonical", "de/index.html", (html) => html.replace(/<link rel="canonical"[^>]*>/, ""), "canonical"],
    ["robots.txt ohne Sitemap", "robots.txt", () => "", "robots.txt"],
    ["eine fehlende Beschreibung", "index.html", (html) => html.replace(/<meta name="description"[^>]*>/, ""), "Beschreibung fehlt"],
    ["ein Datum im Suchindex", "index.html", (html) => html.replace(" data-pagefind-ignore>", ">"), "Datum im Suchindex"],
    ["Reste aus dem Markdown", "index.html", (html) => html.replace("</main>", "<p>[!NOTE]</p></main>"), "Markdown als Text"],
    [
      "index.html als Adresse der Startseite",
      "index.html",
      (html) => html.replace("</head>", '<meta content="https://example.org/index.html"></head>'),
      "index.html",
    ],
  ])("die Prüfung meldet %s", async (_, file, change, problem) => {
    expect((await checkWith(file, change)).join("\n")).toContain(problem);
  });

  test("die Prüfung meldet, was das Projekt verlangt und fehlt", async () => {
    const same = (html: string) => html;
    const problems = await checkWith("index.html", same, { everywhere: ["Impressum"], required: [["index.html", "Preis"]] });
    expect(problems).toContain("only-english.html: „Impressum“ fehlt");
    expect(problems).toContain("index.html: „Preis“ fehlt");
  });
});
