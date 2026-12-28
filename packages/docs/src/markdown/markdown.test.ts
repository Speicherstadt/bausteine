import { describe, expect, test } from "vitest";
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import { rehypeHeadingSlugs, slugify } from "./rehype.ts";
import { imageUrl, pageUrl, remarkPythonMarkdown } from "./remark.ts";
import { translateSource } from "./source.ts";

const processor = await createMarkdownProcessor({
  remarkPlugins: [remarkPythonMarkdown],
  rehypePlugins: [rehypeHeadingSlugs],
  smartypants: false,
  syntaxHighlight: false,
});
const html = async (source: string) => (await processor.render(source)).code;

describe("Attributlisten", () => {
  test("Anker an Überschrift, Link im Listenpunkt und Absatz", async () => {
    expect(await html("## Regeln { #regeln }")).toBe('<h2 id="regeln">Regeln</h2>');
    expect(await html("- [Rules](a.md#regeln){ #regeln }")).toContain('<a href="a.html#regeln" id="regeln">Rules</a></li>');
    expect(await html("All done.\n{ #reihenfolge }")).toBe('<p id="reihenfolge">All done.</p>');
  });

  test("Klassen und Maße an Bildern", async () => {
    const image = await html('![x](screenshots/a.png#only-dark){ .wide width="260" }');
    expect(image).toContain('src="/screenshots/a.png#only-dark"');
    expect(image).toContain('class="wide" width="260"');
  });

  test("geschweifte Klammern im Text bleiben", async () => {
    expect(await html("[a](b.md) {not attributes}")).toContain("{not attributes}");
    expect(await html("`{ #x }`")).toContain("<code>{ #x }</code>");
  });
});

test("Links auf andere Seiten zeigen auf .html, fremde bleiben", () => {
  expect(pageUrl("mail.md")).toBe("mail.html");
  expect(pageUrl("mail.md#a")).toBe("mail.html#a");
  expect(pageUrl("https://github.com/x/README.md")).toBe("https://github.com/x/README.md");
});

test("Bilder aus docs/ liegen an der Wurzel, auch von docs/de/ aus", () => {
  expect(imageUrl("bilder/a.png")).toBe("/bilder/a.png");
  expect(imageUrl("../a.png")).toBe("/a.png");
  expect(imageUrl("./a.png")).toBe("/a.png");
  expect(imageUrl("screenshots/a.png")).toBe("/screenshots/a.png");
  expect(imageUrl("../screenshots/a.png#only-dark")).toBe("/screenshots/a.png#only-dark");
  expect(imageUrl("https://schreibzeug.app/screenshots/a.png")).toBe("https://schreibzeug.app/screenshots/a.png");
});

describe("Hinweiskästen und Klappfragen", () => {
  test("!!! wird ein Kasten, auch in einer Liste", () => {
    expect(translateSource('!!! warning "T"\n    a\n\n    b\n\nc')).toBe(":::caution[T]\na\n\nb\n:::\n\nc");
    expect(translateSource("- x\n\n    !!! note\n        a")).toBe("- x\n\n    :::note\n    a\n    :::");
  });

  test("??? wird <details>", async () => {
    const out = await html('??? question "Why <x>?"\n    Because **so**.');
    expect(out).toContain("<summary>Why &#x3C;x>?</summary>");
    expect(out).toContain("<strong>so</strong>");
    expect(out).toSatisfy((html: string) => html.endsWith("</details>"));
  });

  test("in Codeblöcken bleibt alles", () => {
    const source = "```md\n!!! note\n    a\n```";
    expect(translateSource(source)).toBe(source);
  });

  test("auch <div markdown> in einem Codeblock bleibt", () => {
    const source = "```html\n<div markdown>\nx\n</div>\n```";
    expect(translateSource(source)).toBe(source);
  });

  test("ein unbekannter Typ bricht den Build ab", () => {
    expect(() => translateSource("!!! abstract\n    a")).toThrow("abstract");
  });
});

test("Markdown in <div markdown>", async () => {
  const out = await html('<div class="x" markdown>\n![a](screenshots/a.png)\n</div>');
  expect(out).toContain('<div class="x">\n<p><img');
});

test("Mermaid bleibt Text für das Skript", async () => {
  expect(await html('```mermaid\nA["x<br>y"] --> B\n```')).toBe('<pre class="mermaid not-content">A["x&#x3C;br>y"] --> B</pre>');
});

test("Anker wie Python-Markdown, doppelte nummeriert", async () => {
  expect(slugify("Beispiel – mail & chat")).toBe("beispiel-mail-chat");
  expect(slugify("Für Büro, weißt du")).toBe("fur-buro-weit-du");
  expect(await html("## A\n\n## A")).toContain('id="a_1"');
  expect(await html("[x](#y){ #a }\n\n## A")).toContain('<h2 id="a_1">');
});
