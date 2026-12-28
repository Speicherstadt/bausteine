import { describe, expect, test } from "vitest";
import { imageUrl, pageUrl } from "./links.ts";
import { renderer } from "./render.testing.ts";

const at = (dir: string, more: { base?: string; index?: boolean } = {}) => ({ dir, base: "", index: false, ...more });

describe("Seiten in Unterordnern", () => {
  test("Bilder liegen an der Wurzel, relativ zum Ordner der Seite", () => {
    expect(imageUrl("bild.png", at("adr"))).toBe("/adr/bild.png");
    expect(imageUrl("./x/bild.png", at("adr"))).toBe("/adr/x/bild.png");
    expect(imageUrl("../bild.png", at("adr"))).toBe("/bild.png");
    expect(imageUrl("../../bild.png#only-dark", at("adr"))).toBe("/bild.png#only-dark");
    expect(imageUrl("data:image/png;base64,AA", at("adr"))).toBe("data:image/png;base64,AA");
  });

  test("base kommt vor alle an der Wurzel beginnenden Bilder, nicht vor fremde", () => {
    expect(imageUrl("a.png", at("", { base: "/stellwerk" }))).toBe("/stellwerk/a.png");
    expect(imageUrl("/a.png", at("adr", { base: "/stellwerk" }))).toBe("/stellwerk/a.png");
    expect(imageUrl("//example.org/a.png", at("", { base: "/stellwerk" }))).toBe("//example.org/a.png");
  });

  test("Links bleiben relativ, aus adr/index.md (ausgeliefert als adr.html) mit dem Ordner davor", () => {
    expect(pageUrl("../seite.md#a", at("adr"))).toBe("../seite.html#a");
    expect(pageUrl("adr/x.md")).toBe("adr/x.html");
    expect(pageUrl("0001.md", at("adr", { index: true }))).toBe("adr/0001.html");
    expect(pageUrl("../seite.md", at("adr", { index: true }))).toBe("seite.html");
    expect(pageUrl("#a", at("adr", { index: true }))).toBe("#a");
  });
});

const html = await renderer({ base: "/stellwerk", languages: ["en", "de"] });

describe("beim Rendern", () => {
  test("Ordner und Sprache aus dem Pfad der Datei", async () => {
    expect(await html("![x](bild.png)", "/x/docs/adr/0001.md")).toContain('src="/stellwerk/adr/bild.png"');
    expect(await html("![x](screenshots/a.png)", "/x/docs/de/index.md")).toContain('src="/stellwerk/screenshots/a.png"');
    expect(await html("![x](../screenshots/a.png)", "/x/docs/de/index.md")).toContain('src="/stellwerk/screenshots/a.png"');
  });

  test("auch Bilder über Verweise", async () => {
    expect(await html("![x][b]\n\n[b]: ../b.png", "/x/docs/adr/0001.md")).toContain('src="/stellwerk/b.png"');
  });

  test("rohes HTML wie Markdown", async () => {
    const source =
      '<img src="a.png" srcset="a.png 1x, b.png 2x">\n\n<video src=\'v.mp4\' poster=p.png controls></video>\n\n' +
      '<picture><source srcset="../d.png"><img src="https://example.org/x.png"></picture>\n\nText <a href="seite.md#x">s</a>';
    const out = await html(source, "/x/docs/adr/0001.md");
    expect(out).toContain('src="/stellwerk/adr/a.png" srcset="/stellwerk/adr/a.png 1x, /stellwerk/adr/b.png 2x"');
    expect(out).toContain('src="/stellwerk/adr/v.mp4" poster="/stellwerk/adr/p.png"');
    expect(out).toContain('srcset="/stellwerk/d.png"');
    expect(out).toContain('src="https://example.org/x.png"');
    expect(out).toContain('<a href="seite.html#x">');
  });

  test("Kommentare und Skripte bleiben", async () => {
    expect(await html('<!-- <img src="a.png"> -->')).toBe('<!-- <img src="a.png"> -->');
    expect(await html('<script>"<img src=a.png>"</script>')).toBe('<script>"<img src=a.png>"</script>');
  });

  test("Angriff: ein Anführungszeichen im Pfad bricht nicht aus dem Attribut", async () => {
    const out = await html("<img src='a\" onerror=\"alert(1)'>");
    expect(out).not.toContain(' onerror="alert(1)"');
  });

  test("Angriff: javascript: als Verweis wird nicht zu einer Seite umgeschrieben oder verändert", async () => {
    expect(await html('<a href="javascript:x.md">x</a>')).toContain('href="javascript:x.md"');
  });
});

describe("Attribute und HTML mit Markdown", () => {
  test("ohne Anführungszeichen und an Hervorhebungen", async () => {
    expect(await html("[a](https://example.org){ target=_blank .md-button }")).toContain('class="md-button" target="_blank"');
  });

  test("Angriff: Werte in Attributen bleiben Werte", async () => {
    expect(await html(`[a](b.md){ title='" onmouseover="alert(1)' }`)).not.toContain(' onmouseover="');
  });

  test("<p markdown> wird ein Absatz mit seiner Klasse", async () => {
    const out = await html('<p class="hinweis" markdown><strong>Beta:</strong> siehe [alle](seite.md)\nund mehr.</p>');
    expect(out).toBe('<p class="hinweis"><strong>Beta:</strong> siehe <a href="seite.html">alle</a>\nund mehr.</p>');
  });

  test("Leerzeilen in rohem HTML machen keinen Codeblock daraus", async () => {
    const out = await html('<div class="a">\n  <div>\n\n    <span>x</span>\n\n  </div></div>\n\nDanach **fett**');
    expect(out).not.toContain("<pre>");
    expect(out).toContain("<strong>fett</strong>");
  });

  test('<div align="center"> mit Markdown zwischen Leerzeilen bleibt wie auf GitHub', async () => {
    expect(await html("<div>\n\n**fett**\n\n</div>")).toContain("<strong>fett</strong>");
  });

  test("ein <a> allein auf seiner Zeile verschluckt das Markdown darin nicht", async () => {
    const out = await html('<div markdown>\n<a href="demo/">\n![a](a.png)\n![b](b.png)\n</a>\n</div>');
    expect(out.match(/<img /g)).toHaveLength(2);
    expect(out).toContain('<a href="demo/">');
  });

  test("Angriff: ein Klassenwert an <p markdown> wird nicht zu HTML", async () => {
    expect(await html('<p class="<script>alert(1)</script> ok" markdown>x</p>')).toBe('<p class="ok">x</p>');
  });
});

describe("Links an der Wurzel meinen die Wurzel der Website", () => {
  test("base kommt davor, in Markdown und in rohem HTML, nicht vor fremde Adressen", async () => {
    expect(pageUrl("/demo/", at("", { base: "/stellwerk" }))).toBe("/stellwerk/demo/");
    expect(pageUrl("//example.org/x", at("", { base: "/stellwerk" }))).toBe("//example.org/x");
    const out = await html('[a](/demo/) <a href="/demo/#x">b</a>', "/x/docs/seite.md");
    expect(out).toContain('<a href="/stellwerk/demo/">a</a>');
    expect(out).toContain('<a href="/stellwerk/demo/#x">b</a>');
  });
});

test("die Quellen dürfen in einem anderen Ordner liegen", async () => {
  const handbook = await renderer({ docsDir: "handbuch" });
  expect(await handbook("![x](bild.png)", "/x/handbuch/adr/0001.md")).toContain('src="/adr/bild.png"');
});
