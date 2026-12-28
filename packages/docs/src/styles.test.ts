import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "vitest";

const showcase = readFileSync(join(import.meta.dirname, "styles/showcase.css"), "utf-8");

test("ob das Menü neben der Seite steht, entscheidet nur das Front Matter, nicht .showcase-hero", () => {
  expect(showcase).not.toContain(".sidebar");
  const rules = showcase.match(/:root[^{]*:has\(\.showcase-hero\)[^{]*/g) ?? [];
  expect(rules.filter((selector) => !selector.includes("dt-hide-navigation"))).toEqual([]);
});

test("der Name im Kopf wird nie mitten im Wort getrennt, was nicht passt, endet mit „…“", () => {
  const menu = readFileSync(join(import.meta.dirname, "styles/menu.css"), "utf-8");
  const title = menu.match(/[^{}]*\.site-title[^{]*\{[^}]*\}/g)?.join("") ?? "";
  expect(title).toContain("text-overflow: ellipsis");
  expect(title).not.toMatch(/overflow-wrap|word-break|hyphens/);
});

test("Überschriften am Handy: kleinere Schrift, getrennt nur sehr lange Wörter und dann mit Trennstrich", () => {
  const content = readFileSync(join(import.meta.dirname, "styles/content.css"), "utf-8");
  const phone = content.slice(content.indexOf("/* Überschriften am Handy"));
  for (const level of ["h1", "h2"]) expect(phone).toContain(`.sl-markdown-content :is(${level}, .sl-heading-wrapper.level-${level}) {\n    font-size: clamp(`);
  expect(phone).toMatch(/\.dt-word \{[^}]*display: inline-block;[^}]*hyphens: auto;/);
});
