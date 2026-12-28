import type { Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import { expect, test } from "vitest";
import { rehypeTableCode } from "./table-code.ts";

const marked = (html: string) => {
  const tree: Root = fromHtml(html, { fragment: true });
  rehypeTableCode()(tree);
  return toHtml(tree);
};

const cell = (content: string) => `<table><tbody><tr><td>${content}</td></tr></tbody></table>`;
const wrap = (word: string) => `<span class="dt-wrap">${word}</span>`;

test("lange Codewörter in Tabellen dürfen umbrechen, die kurzen daneben nicht", () => {
  expect(marked(cell("<code>DATABASE_URL_FILE</code>"))).toContain(`<code class="dt-code">${wrap("DATABASE_URL_FILE")}</code>`);
  expect(marked(cell("<code>DELETE /api/v1/empfaenger/:id</code>"))).toContain(`DELETE ${wrap("/api/v1/empfaenger/:id")}</code>`);
});

test("ab 15 Zeichen, gezählt je Wort", () => {
  expect(marked(cell("<code>abcdefghijklmno</code>"))).toContain(wrap("abcdefghijklmno"));
  for (const code of ["abcdefghijklmn", "docker compose up -d"]) expect(marked(cell(`<code>${code}</code>`))).toContain(`<code class="dt-code">${code}</code>`);
});

test("auch im Tabellenkopf und in Hervorhebungen; vorhandene Klassen bleiben", () => {
  const long = "SMTP_PASSWORD_FILE";
  expect(marked(`<table><thead><tr><th><strong><code class="x">${long}</code></strong></th></tr></thead></table>`)).toContain(
    `<code class="x dt-code">${wrap(long)}</code>`,
  );
});

test("nicht außerhalb von Tabellen oder von Code, Überschriften bleiben, wie sie sind", () => {
  const long = "SMTP_PASSWORD_FILE";
  for (const html of [
    `<p><code>${long}</code></p>`,
    cell(long),
    '<h2 id="a">Die <a href="b">Verfahrensdokumentation</a></h2>',
    `<h3><code>${long}</code></h3>`,
  ]) {
    expect(marked(html)).toBe(html);
  }
});
