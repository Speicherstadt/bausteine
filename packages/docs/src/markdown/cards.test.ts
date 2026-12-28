import { expect, test } from "vitest";
import type { Root } from "hast";
import { fromHtml } from "hast-util-from-html";
import { toHtml } from "hast-util-to-html";
import { rehypeCards } from "./cards.ts";

const rendered = (html: string) => {
  const tree: Root = fromHtml(html, { fragment: true });
  rehypeCards({ mail: "<svg></svg>" })(tree);
  return toHtml(tree);
};

const table = (head: string, title: string) =>
  `<table><thead><tr><th>${head}</th><th></th></tr></thead><tbody><tr><td>${title}</td><td>Text</td></tr></tbody></table>`;

test("eine Tabelle ohne Kopf, deren Zeilen mit einem Link beginnen, wird zu Karten", () => {
  const html = rendered(table("", '<a href="../mail.md"><strong>Mail</strong></a>'));
  expect(html).toSatisfy((html: string) => html.startsWith('<ul class="dt-cards"><li class="dt-card"><svg'));
  expect(html).toContain('<div class="dt-card-text">Text</div>');
  expect(html).not.toContain("<table");
});

test("ohne Symbol für die Seite bleibt die Karte ohne", () => {
  expect(rendered(table("", '<a href="x.md">X</a>'))).not.toContain("<svg");
});

test("andere Tabellen bleiben Tabellen", () => {
  expect(rendered(table("Name", '<a href="mail.md">Mail</a>'))).toSatisfy((html: string) => html.startsWith("<table"));
  expect(rendered(table("", "Port"))).toSatisfy((html: string) => html.startsWith("<table"));
  expect(rendered(table("", '<a href="mail.md">Mail</a> und mehr'))).toSatisfy((html: string) => html.startsWith("<table"));
});
