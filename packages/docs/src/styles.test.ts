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

const content = readFileSync(join(import.meta.dirname, "styles/content.css"), "utf-8");
const phone = content.slice(content.indexOf("/* Überschriften am Handy"), content.indexOf(".sl-markdown-content .sl-heading-wrapper.level-h2 {"));

test("Überschriften am Handy: kleinere Schrift, ein Wort wird nur getrennt, wenn es allein nicht in die Zeile passt", () => {
  expect(phone).toMatch(/:is\(h1, h2, h3, h4\),[^{]*:is\(h1, h2, h3, h4\) code \{\s*overflow-wrap: break-word;\s*hyphens: manual;/);
  expect(content).not.toContain("dt-word");
});

test("der Einstieg bleibt am Handy groß: ab 360 px so groß wie ohne die Regeln für Überschriften", () => {
  const selectors = phone.match(/^ {2}\.sl-markdown-content[^{]*level-h[12][^{]*/gm) ?? [];
  expect(selectors).toHaveLength(2);
  for (const selector of selectors) expect(selector).toContain(":not(.showcase-hero *)");
  const [, min, vw, max] = showcase.match(/font-size: clamp\(([\d.]+)rem, ([\d.]+)vw, ([\d.]+)rem\)/) ?? [];
  expect(Number(vw) * 3.6).toBeGreaterThanOrEqual(Number(max) * 16);
  expect(Number(min)).toBeLessThan(Number(max));
});

test("Code in Tabellen, den der Build nicht sieht (rohes HTML), bricht am Handy weiter um", () => {
  expect(content).toMatch(/:is\(th, td\) code:not\(\.dt-code\) \{\s*overflow-wrap: anywhere;/);
  expect(content).toMatch(/td:has\(code:not\(\.dt-code\)\) \{\s*min-width: 6rem;/);
});
