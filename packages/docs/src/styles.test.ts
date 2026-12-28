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
