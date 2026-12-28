import type { Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import { expect, test } from "vitest";
import { rehypeLongWords } from "./long-words.ts";

const marked = (html: string) => {
  const tree: Root = fromHtml(html, { fragment: true });
  rehypeLongWords()(tree);
  return toHtml(tree);
};

const cell = (code: string) => `<table><tbody><tr><td><code>${code}</code></td></tr></tbody></table>`;
const wrap = (word: string) => `<span class="dt-wrap">${word}</span>`;

test("lange Codewörter in Tabellen dürfen umbrechen, die kurzen daneben nicht", () => {
  expect(marked(cell("DATABASE_URL_FILE"))).toContain(`<code>${wrap("DATABASE_URL_FILE")}</code>`);
  expect(marked(cell("DELETE /api/v1/empfaenger/:id"))).toContain(`<code>DELETE ${wrap("/api/v1/empfaenger/:id")}</code>`);
});

test("ab 15 Zeichen, gezählt je Wort", () => {
  expect(marked(cell("abcdefghijklmno"))).toContain(wrap("abcdefghijklmno"));
  for (const code of ["abcdefghijklmn", "docker compose up -d"]) expect(marked(cell(code))).toContain(`<code>${code}</code>`);
});

test("auch im Tabellenkopf und in Hervorhebungen, nicht außerhalb von Tabellen oder von Code", () => {
  const long = "SMTP_PASSWORD_FILE";
  expect(marked(`<table><thead><tr><th><strong><code>${long}</code></strong></th></tr></thead></table>`)).toContain(wrap(long));
  for (const html of [`<p><code>${long}</code></p>`, `<table><tbody><tr><td>${long}</td></tr></tbody></table>`]) expect(marked(html)).toBe(html);
});

const word = (text: string) => `<span class="dt-word">${text}</span>`;

test("lange Wörter in Überschriften, je Teil zwischen Leerraum, Bindestrich und Schrägstrich", () => {
  expect(marked('<h1 id="a">Die Verfahrensdokumentation</h1>')).toBe(`<h1 id="a">Die ${word("Verfahrensdokumentation")}</h1>`);
  expect(marked("<h3><em>E-Rechnungen/Gewerbesteuer</em></h3>")).toBe(`<h3><em>E-Rechnungen/${word("Gewerbesteuer")}</em></h3>`);
});

test("nicht bis 12 Zeichen, nicht in Code und nicht im Text", () => {
  for (const html of ["<h2>Installation</h2>", "<h2><code>DATABASE_URL_FILE</code></h2>", "<p>Verfahrensdokumentation</p>"]) {
    expect(marked(html)).toBe(html);
  }
});
