import { execFile } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { check, hints, type Rules } from "./check.ts";

const packageDir = join(import.meta.dirname, "..");
const example = join(packageDir, "example/website");
const bilingual = join(packageDir, "test/two-languages/website");
const subpath = join(packageDir, "test/subpath/website");
const page = (website: string, name: string) => readFileSync(join(website, "dist", name), "utf-8");

const build = (website: string, env: Record<string, string> = {}) =>
  promisify(execFile)(process.execPath, ["--bun", join(packageDir, "node_modules/.bin/astro"), "build", "--force"], {
    cwd: website,
    // Nicht die ganze Umgebung: Im Release-Job stünde ein Token darin
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ASTRO_TELEMETRY_DISABLED: "1", NODE_ENV: "production", ...env },
  });

beforeAll(() => Promise.all([example, bilingual, subpath].map((website) => build(website))), 90_000);

describe("example/, eine Sprache", () => {
  const rules = { site: "https://example.org", languages: ["de"], everywhere: ["Impressum"] };

  test("die Prüfung findet nichts", async () => {
    expect(await check(join(example, "dist"), rules)).toEqual([]);
  });

  test("Hinweise gibt es zu den Längen, zur Startseite keinen", async () => {
    const found = (await hints(join(example, "dist"), rules)).join("\n");
    expect(found).toContain("Zeichen");
    expect(found).not.toContain("kein Link in die Doku");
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

  test("das große Bild neben dem Menü lädt nur so breit wie der Text", () => {
    expect(page(example, "index.html")).toMatch(/<img(?=[^>]*alt="Aufnahme groß")(?=[^>]*sizes="\(min-width: 60em\) 50rem, 100vw")/);
  });

  test("das Menü holt den aktuellen Eintrag in die Sicht", () => {
    expect(page(example, "anleitung.html")).toContain('getElementById("starlight__sidebar")');
  });

  test("„Doku“ steht im Kopf und im Menü und führt auf die erste Seite nach der Startseite", () => {
    const links = (name: string) => page(example, name).match(/<a href="[^"]*" class="dt-docs[^>]*>/g) ?? [];
    expect(links("index.html")).toHaveLength(2);
    expect(links("index.html").join()).toContain('href="/anleitung.html"');
    expect(links("index.html").join()).not.toContain("aria-current");
    for (const link of links("anleitung.html")) expect(link).toContain('aria-current="page"');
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
    // Kein noindex neben einem canonical auf eine andere Seite: Die Signale widersprächen sich
    expect(html).not.toMatch(/data-pagefind-body|hreflang=|content="noindex|application\/ld\+json/);
    expect(page(bilingual, "only-english.html")).not.toContain("hreflang=");
  });

  test("Vorschau für X, ohne eigene Angaben WebSite auf der Startseite", () => {
    const home = page(bilingual, "de/index.html");
    expect(home).toContain('name="twitter:title" content="Startseite"');
    expect(home).toMatch(/name="twitter:description" content="[^"]+"/);
    expect(home).toContain('name="twitter:image" content="https://example.org/pictures/a.png"');
    const data = JSON.parse(home.match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? "{}");
    expect(data).toMatchObject({ "@type": "WebSite", name: "Example", url: "https://example.org/de/", inLanguage: "de" });
    expect(page(bilingual, "only-english.html")).not.toContain("application/ld+json");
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

  test("mit dates: false fehlt das Datum ohne Meldung, etwa ohne git im Container", async () => {
    const undated = (html: string) => html.replaceAll("<time datetime=", "<time ");
    expect(await checkWith("index.html", undated)).toContain("index.html: Datum fehlt");
    expect(await checkWith("index.html", undated, { dates: false })).toEqual([]);
  });

  test("die Prüfung meldet, was das Projekt verlangt und fehlt", async () => {
    const same = (html: string) => html;
    const problems = await checkWith("index.html", same, { everywhere: ["Impressum"], required: [["index.html", "Preis"]] });
    expect(problems).toContain("only-english.html: „Impressum“ fehlt");
    expect(problems).toContain("index.html: „Preis“ fehlt");
  });
});

describe("test/subpath/, unter https://example.org/projekt/", () => {
  const rules: Rules = { site: "https://example.org/projekt/", languages: ["en", "de"], later: ["/demo/"], llms: true };
  const html = (name: string) => page(subpath, name);

  test("die Prüfung findet nichts", async () => {
    expect(await check(join(subpath, "dist"), rules)).toEqual([]);
  });

  test("„Doku“ bleibt in der Sprache und unter dem Unterpfad", () => {
    expect(html("de/index.html")).toMatch(/<a href="\/projekt\/de\/guide\.html" class="dt-docs[^>]*>\s*Doku\s*<\/a>/);
    expect(html("adr/decision.html")).toMatch(/<a href="\/projekt\/guide\.html" class="dt-docs[^>]*aria-current="true"/);
  });

  test("alle Adressen tragen den Unterpfad", () => {
    const home = html("index.html");
    expect(home).toContain('<link rel="canonical" href="https://example.org/projekt/"');
    expect(home).toContain('hreflang="de" href="https://example.org/projekt/de/"');
    expect(home).toContain('content="https://example.org/projekt/bild.png"');
    expect(home).toContain('href="/projekt/sitemap.xml"');
    expect(home).toMatch(/<img[^>]*src="\/projekt\/_astro\/[^"]*\.webp/);
    expect(html("sitemap.xml")).toContain("<loc>https://example.org/projekt/guide.html</loc>");
  });

  test("eine Seite in einer Gruppe des Menüs nennt ihren Weg, die erste Seite der Gruppe nicht", () => {
    const data = JSON.parse(html("setup.html").match(/<script type="application\/ld\+json">(.*?)<\/script>/)?.[1] ?? "{}");
    expect(data.itemListElement.map(({ name, item }: Record<string, string>) => [name, item])).toEqual([
      ["Subpath", "https://example.org/projekt/"],
      ["Operations", "https://example.org/projekt/guide.html"],
      ["Setup", "https://example.org/projekt/setup.html"],
    ]);
    expect(html("guide.html")).not.toContain("BreadcrumbList");
  });

  test("umgezogene Abschnitte: Das Skript steht nur auf der alten Seite, je Sprache mit eigenem Ziel", () => {
    expect(html("guide.html")).toContain('data-moved="{&quot;früher-hier&quot;:&quot;/projekt/setup.html#setup&quot;}"');
    expect(html("de/guide.html")).toContain("/projekt/de/setup.html#setup");
    expect(html("setup.html")).not.toContain("data-moved");
  });

  test("Dateien aus docs/ liegen unter derselben Adresse, andere nicht", () => {
    for (const file of ["bild.png", "assets/seite.js", "assets/seite.css", "robots.txt"]) expect(existsSync(join(subpath, "dist", file))).toBe(true);
    expect(existsSync(join(subpath, "dist/index.md.bak"))).toBe(false);
    expect(html("guide.html")).toContain('<script type="module" src="assets/seite.js"></script>');
  });

  test("eine Ersatzseite lädt dieselben Skripte und Stile", () => {
    expect(html("de/guide.html")).toContain('<script type="module" src="../assets/seite.js"></script>');
    expect(html("de/guide.html")).toContain('href="../assets/seite.css"');
  });

  test("die Weiterleitung nimmt den Anker mit und ist weder in Sitemap noch Suche", () => {
    const moved = html("old.html");
    expect(moved).toContain('content="0; url=guide.html#part"');
    expect(moved).toContain('const to="guide.html#part";location.replace(location.hash?to.split("#")[0]+location.hash:to)');
    expect(moved).toContain('<meta name="robots" content="noindex"');
    expect(moved).not.toMatch(/data-pagefind-body|text\/markdown/);
    expect(html("sitemap.xml")).not.toContain("old.html");
    expect(existsSync(join(subpath, "dist/old.md"))).toBe(false);
  });

  test("Weiterleitungen an die Wurzel bleiben unter dem Unterpfad, die auf .md führen auf die Seite", () => {
    expect(html("adr/root.html")).toContain('content="0; url=/projekt/guide.html"');
    expect(html("adr/source.html")).toContain('content="0; url=../guide.html#part"');
  });

  test("eine Seite ohne Eintrag im Menü heißt wie ihre Überschrift, die einmal dasteht", () => {
    const decision = html("adr/decision.html");
    expect(decision).toContain("<title>Decision: files from docs - Subpath</title>");
    expect(decision.match(/<h1\b/g)).toHaveLength(1);
    expect(decision).not.toContain("data-pagefind-body");
    expect(html("sitemap.xml")).toContain("adr/decision.html");
  });

  test("kurze Adressen, llms.txt und Markdown", () => {
    expect(html("guide/index.html")).toContain("url=../guide.html");
    expect(html("llms.txt")).toContain("## Operations\n\n- [Guide](https://example.org/projekt/guide.md): ");
    expect(html("guide.md")).toContain("url: https://example.org/projekt/guide.html\n---\n\n# Guide");
    expect(html("de/index.md")).toContain('title: "Startseite"');
    expect(html("guide.html")).toContain('<link rel="alternate" type="text/markdown" href="https://example.org/projekt/guide.md"');
  });

  test("hide: [navigation] und die Sprache des Browsers nur auf der ersten Startseite", () => {
    expect(html("guide.html")).toContain('name="dt-hide-navigation"');
    // Ohne Menü geht das große Bild über die ganze Breite
    expect(html("guide.html")).toMatch(/<img(?=[^>]*alt="Large")(?=[^>]*sizes="\(min-width: 60em\) 90rem, 100vw")/);
    expect(html("index.html")).toContain("docs-language:/projekt");
    expect(html("index.html")).toContain('{"en":"/projekt/","de":"/projekt/de/"}');
    for (const other of ["guide.html", "de/index.html"]) expect(html(other)).not.toContain("location.replace(homes[lang]");
    expect(page(bilingual, "index.html")).toContain("docs-language:/");
    expect(page(example, "index.html")).not.toContain("docs-language:");
  });

  test("mit `accent.button` trägt der Hauptknopf die Akzentfarbe", () => {
    expect(page(subpath, "index.html")).toContain("--dt-button:var(--dt-accent)");
    expect(page(bilingual, "index.html")).not.toContain("--dt-button:");
  });

  test("Angriff: eine Seite in nav, die weiterleitet, bricht den Build ab", async () => {
    const copy = mkdtempSync(join(packageDir, "test/tmp-"));
    try {
      cpSync(join(packageDir, "test/subpath"), copy, { recursive: true });
      const nav = join(copy, "website/src/nav.ts");
      writeFileSync(nav, readFileSync(nav, "utf-8").replace('["guide", "Guide", "Anleitung"]', '["old", "Old", "Alt"]'));
      await expect(build(join(copy, "website"))).rejects.toThrow("Weiterleitung");
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }, 60_000);

  test("die Quellen liegen in handbuch/, eine Seite behält Punkt und Großbuchstaben im Namen", async () => {
    const copy = mkdtempSync(join(packageDir, "test/tmp-"));
    try {
      cpSync(join(packageDir, "test/subpath"), copy, { recursive: true });
      renameSync(join(copy, "docs"), join(copy, "handbuch"));
      writeFileSync(join(copy, "handbuch/Stand-1.2.md"), "---\ndescription: Stand\n---\n\n# Stand\n\n![Bild](bild.png)\n");
      const change = (file: string, from: string, to: string) => {
        const path = join(copy, "website", file);
        writeFileSync(path, readFileSync(path, "utf-8").replace(from, to));
      };
      change("astro.config.ts", "nav,\n", 'nav,\n    docsDir: "handbuch",\n');
      change("astro.config.ts", "../docs/assets", "../handbuch/assets");
      change("src/content.config.ts", "titles, pattern", 'titles, docsDir: "handbuch", pattern');
      const website = join(copy, "website");
      await build(website);
      const html = page(website, "Stand-1.2.html");
      expect(html).toContain("/projekt/_astro/bild.");
      expect(html).toContain("https://github.com/example/example/edit/main/handbuch/Stand-1.2.md");
      expect(existsSync(join(website, "dist/assets/seite.js"))).toBe(true);
    } finally {
      rmSync(copy, { recursive: true, force: true });
    }
  }, 60_000);
});

test("ohne Repository baut die Website, und die Prüfung meldet die fehlenden Daten", async () => {
  const copy = mkdtempSync(join(packageDir, "test/tmp-"));
  try {
    cpSync(join(packageDir, "example"), copy, { recursive: true });
    const website = join(copy, "website");
    rmSync(join(website, "public/robots.txt"));
    writeFileSync(join(copy, "docs/anleitung.md"), `${readFileSync(join(copy, "docs/anleitung.md"), "utf-8")}\n\`\`\`caddy\nexample.org {\n}\n\`\`\`\n`);
    // Wie ein eingehängter Worktree, dessen Verzeichnis von git fehlt
    const { stdout, stderr } = await build(website, { GIT_DIR: join(copy, "fehlt") });
    expect(stdout + stderr).toContain("ohne Änderungsdatum");
    expect(stdout + stderr).not.toContain("language could not be found");
    expect(page(website, "robots.txt")).toContain("Sitemap: https://example.org/sitemap.xml");
    expect(await check(join(website, "dist"), { site: "https://example.org", languages: ["de"] })).toContain("anleitung.html: Datum fehlt");
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}, 60_000);

test("ohne Adresse und Repository: noindex, keine Sitemap, kein Verweis auf GitHub, und die Prüfung findet nichts", async () => {
  const copy = mkdtempSync(join(packageDir, "test/tmp-"));
  try {
    cpSync(join(packageDir, "test/two-languages"), copy, { recursive: true });
    const website = join(copy, "website");
    rmSync(join(website, "public/robots.txt"));
    rmSync(join(website, "dist"), { recursive: true, force: true });
    const config = join(website, "astro.config.ts");
    const changed = readFileSync(config, "utf-8")
      .replace('site: "https://example.org"', 'site: "/doku/"')
      .replace('title: "Example"', 'title: "Handbuch Warenwirtschaft"')
      .replace(/ +repo: .*\n/, "    llms: true,\n");
    writeFileSync(config, changed);
    const { stdout, stderr } = await build(website);
    expect(stdout + stderr).not.toContain("Sterne und Forks");
    const rules = { site: "/doku", languages: ["en", "de"], llms: true };
    // Die Kopie hat keine Commits
    expect((await check(join(website, "dist"), rules)).filter((problem) => !problem.includes("Datum fehlt"))).toEqual([]);
    for (const file of ["sitemap.xml", "robots.txt"]) expect(existsSync(join(website, "dist", file))).toBe(false);
    for (const name of ["index.html", "de/only-english.html"]) {
      const html = page(website, name);
      expect(html).toContain('name="robots" content="noindex"');
      expect(html).toContain('name="dt-long-title"');
      expect(html).not.toMatch(/rel="canonical"|rel="sitemap"|og:url|og:image|hreflang="|application\/ld\+json|github\.com|class="dt-repo|dt-menu-footer"/);
    }
    expect(page(website, "index.html")).toContain('href="/doku/only-english.html" class="dt-docs"');
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
}, 60_000);

test("lastmod aus dem letzten Commit der Datei, im flachen Klon keines: Jede Seite trüge das Datum des neuesten", async () => {
  const source = mkdtempSync(join(tmpdir(), "docs-flach-"));
  const copy = mkdtempSync(join(packageDir, "test/tmp-"));
  try {
    cpSync(join(packageDir, "example"), source, { recursive: true, filter: (path) => !/(node_modules|dist|\.astro)$/.test(path) });
    const git = (cwd: string, date: string, ...args: string[]) =>
      promisify(execFile)("git", ["-c", "user.name=Test", "-c", "user.email=test@example.org", "-c", "commit.gpgsign=false", ...args], {
        cwd,
        env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
      });
    await git(source, "2020-01-01T12:00:00Z", "init", "--quiet");
    await git(source, "2020-01-01T12:00:00Z", "add", ".");
    await git(source, "2020-01-01T12:00:00Z", "commit", "--quiet", "-m", "alt");
    writeFileSync(join(source, "neu.txt"), "neu");
    await git(source, "2024-01-01T12:00:00Z", "add", ".");
    await git(source, "2024-01-01T12:00:00Z", "commit", "--quiet", "-m", "neu");
    const website = join(copy, "website");
    const clone = async (...depth: string[]) => {
      rmSync(copy, { recursive: true, force: true });
      await git(packageDir, "2024-01-01T12:00:00Z", "clone", "--quiet", ...depth, `file://${source}`, copy);
      await build(website);
    };
    await clone();
    expect(page(website, "sitemap.xml")).toContain("<loc>https://example.org/anleitung.html</loc><lastmod>2020-01-01T12:00:00.000Z</lastmod>");
    await clone("--depth", "1");
    expect(page(website, "sitemap.xml")).toContain("<loc>https://example.org/anleitung.html</loc>");
    expect(page(website, "sitemap.xml")).not.toContain("<lastmod>");
    // Das Datum unter der Seite bleibt, sonst meldete check „Datum fehlt“ in jeder CI ohne ganze Historie
    expect(page(website, "anleitung.html")).toContain('<time datetime="2024-01-01');
  } finally {
    rmSync(source, { recursive: true, force: true });
    rmSync(copy, { recursive: true, force: true });
  }
}, 60_000);
