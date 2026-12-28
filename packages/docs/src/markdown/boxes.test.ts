import { describe, expect, test } from "vitest";
import { renderer } from "./render.testing.ts";

const html = await renderer({ languages: ["de", "en", "fr"], boxTitles: { fr: { important: "Important !" } } });
const title = (variant: string, text: string) => `<aside data-variant="${variant}"><p>${text}</p>`;
const page = "/x/docs/a.md";
const english = "/x/docs/en/a.md";

describe("Hinweise im Stil von GitHub", () => {
  test.each([
    ["NOTE", "note", "Hinweis", "Note"],
    ["TIP", "tip", "Tipp", "Tip"],
    ["IMPORTANT", "tip", "Wichtig", "Important"],
    ["WARNING", "caution", "Warnung", "Warning"],
    ["CAUTION", "danger", "Vorsicht", "Caution"],
  ])("[!%s] mit Titel in der Sprache der Seite", async (type, variant, german, other) => {
    expect(await html(`> [!${type}]\n> Text`, page)).toBe(`${title(variant, german)}<p>Text</p></aside>`);
    expect(await html(`> [!${type}]\n> Text`, english)).toContain(title(variant, other));
  });

  test("andere Sprachen: Englisch, solange das Projekt nichts angibt", async () => {
    expect(await html("> [!NOTE]\n> x", "/x/docs/fr/a.md")).toContain("<p>Note</p>");
    expect(await html("> [!IMPORTANT]\n> x", "/x/docs/fr/a.md")).toContain("<p>Important !</p>");
  });

  test("mehrzeilig, mit Liste und Codeblock, eingerückt in einer Liste", async () => {
    const out = await html("- Punkt\n\n  > [!WARNING]\n  > Erst:\n  >\n  > - a\n  > - b\n  >\n  > ```sh\n  > ls\n  > ```");
    expect(out).toMatch(/^<ul><li><p>Punkt<\/p><aside data-variant="caution">/);
    expect(out).toContain("<li>a</li>");
    expect(out).toContain('<code class="language-sh">ls');
    expect(out).not.toContain("[!");
  });

  test("eigener Titel und einklappbar, wie pymdownx.quotes", async () => {
    expect(await html("> [!NOTE] Gut zu **wissen**\n> x")).toContain("<p>Gut zu <strong>wissen</strong></p><p>x</p>");
    expect(await html("> [!NOTE]-\n> x")).toContain("<summary>Hinweis</summary>");
    expect(await html("> [!WARNING]+\n> x")).toMatch(/^<details[^>]* open><summary>Warnung<\/summary>/);
  });

  test("Zitate ohne Marker und unbekannte Marker bleiben Zitate", async () => {
    expect(await html("> Nur ein Zitat.")).toBe("<blockquote><p>Nur ein Zitat.</p></blockquote>");
    expect(await html("> [!FOO]\n> x")).toContain("<blockquote>");
  });
});

describe("!!! und ???", () => {
  test.each([
    ["note", "note", "Hinweis"],
    ["abstract", "note", "Zusammenfassung"],
    ["info", "note", "Info"],
    ["tip", "tip", "Tipp"],
    ["success", "tip", "Erfolg"],
    ["question", "note", "Frage"],
    ["warning", "caution", "Warnung"],
    ["failure", "danger", "Fehlschlag"],
    ["danger", "danger", "Gefahr"],
    ["bug", "danger", "Fehler"],
    ["example", "note", "Beispiel"],
    ["quote", "note", "Zitat"],
    ["hint", "tip", "Tipp"],
    ["attention", "caution", "Warnung"],
  ])("!!! %s", async (type, variant, german) => {
    expect(await html(`!!! ${type}\n    x`)).toBe(`${title(variant, german)}<p>x</p></aside>`);
  });

  test("eigener Titel, Zusätze wie inline end, verschachtelt", async () => {
    const out = await html('!!! note inline end "T"\n    a\n\n    !!! tip\n        b\n\n    c\nd');
    expect(out).toBe(`${title("note", "T")}<p>a</p>${title("tip", "Tipp")}<p>b</p></aside><p>c</p></aside><p>d</p>`);
  });

  test("??? ohne Titel bekommt den übersetzten, ???+ ist offen", async () => {
    expect(await html("??? info\n    x", english)).toContain("<summary>Info</summary>");
    expect(await html("???+ question\n    x")).toMatch(/^<details[^>]* open><summary>Frage<\/summary><p>x<\/p><\/details>$/);
  });

  test("ein unbekannter Typ bricht den Build ab", async () => {
    await expect(html("!!! foo\n    a")).rejects.toThrow("foo: unbekannter Typ");
    await expect(html("??? foo\n    a")).rejects.toThrow("foo: unbekannter Typ");
  });

  test("Angriff: HTML im Titel bleibt Text", async () => {
    const out = await html('!!! note "<img src=x onerror=alert(1)>"\n    a\n\n??? info "</summary><script>"\n    b');
    expect(out).not.toMatch(/<img|<script/);
    expect(out).toContain("&#x3C;img");
    expect(await html('??? info "`<x>` an"\n    b')).toContain("<summary><code>&#x3C;x></code> an</summary>");
  });
});

describe('Inhalts-Tabs === "Titel"', () => {
  test("aufeinanderfolgende bilden eine Gruppe, mit Codeblöcken", async () => {
    const out = await html('=== "A"\n\n    ```sh\n    ls\n    ```\n\n=== "B"\n    zwei\n\nDanach\n\n=== "C"\n    drei');
    expect(out.match(/class="dt-tabs"/g)).toHaveLength(2);
    expect(out.match(/class="dt-tab"/g)).toHaveLength(3);
    expect(out).toContain('<div class="dt-tab"><p class="dt-tab-title">A</p><pre><code class="language-sh">ls');
    expect(out).not.toContain("===");
  });

  test("=== ! beginnt eine neue Gruppe, in Listen", async () => {
    const out = await html('1. Schritt\n\n    === "A"\n        a\n\n    ===! "B"\n        b');
    expect(out).toMatch(/^<ol><li><p>Schritt<\/p><div class="dt-tabs">/);
    expect(out.match(/class="dt-tabs"/g)).toHaveLength(2);
  });

  test("Angriff: HTML im Titel eines Tabs bleibt Text", async () => {
    const out = await html('=== "<script>alert(1)</script>"\n    a');
    expect(out).not.toContain("<script>");
  });
});

test('`!!! note ""` ist wie bei Material ein Kasten ohne Titel', async () => {
  const render = await renderer({ languages: ["de"] });
  const out = await render('!!! warning ""\n    Nur **Text**.');
  expect(out).toBe(
    '<aside class="starlight-aside starlight-aside--caution" aria-label="Warnung"><div class="starlight-aside__content"><p>Nur <strong>Text</strong>.</p></div></aside>',
  );
});

// Git checkt unter Windows gern mit CRLF aus (core.autocrlf)
test.each([
  '!!! note "T"\n    Text\n\nDanach',
  '=== "A"\n    a\n\n=== "B"\n    b\n',
  "> [!NOTE]\n> Text",
  '<div class="grid cards" markdown>\n\n- **a**\n\n</div>\n\nDanach',
  "<p markdown>\n**b**\n</p>",
  "# Kopf { #anker }\n\nText\n{ .lead }\n",
])("Zeilenenden CRLF ändern nichts: %j", async (source) => {
  expect(await html(source.replaceAll("\n", "\r\n"), page)).toBe(await html(source, page));
});

// CommonMark: ein Codeblock darf auf der Zeile eines Listenpunkts beginnen; ``` mit ` dahinter ist Code im Text
test.each(["- ```sh\n  ls\n  ```", "1. ~~~\n   ls\n   ~~~", "```a``` steht im Text"])("nach %j wird weiter übersetzt", async (start) => {
  expect(await html(`${start}\n\n!!! note\n    Text`, page)).toContain('<aside data-variant="note">');
});
