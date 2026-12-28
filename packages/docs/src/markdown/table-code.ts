/**
 * Lange Codewörter in Tabellen (Umgebungsvariablen, Pfade) stehen in `dt-wrap` und dürfen am Handy umbrechen
 * (styles/content.css). Kurze bleiben ganz: Dürfte jedes, zerfielen sie in schmalen Spalten in einzelne Buchstaben.
 */
import type { ElementContent, Nodes, Root } from "hast";

/** So lang darf ein Wort sein, ohne die Spalten daneben aus dem Bild zu schieben */
const LONG = 14;

/** Die Leerräume bleiben eigene Stücke, damit der Text derselbe bleibt */
const wrapLong = (text: string): ElementContent[] =>
  text
    .split(/(\s+)/)
    .filter(Boolean)
    .map((value) =>
      value.length > LONG && value.trim()
        ? { type: "element", tagName: "span", properties: { className: ["dt-wrap"] }, children: [{ type: "text", value }] }
        : { type: "text", value },
    );

const mark = (node: Nodes, { cell, code }: { cell: boolean; code: boolean }) => {
  if (!("children" in node)) return;
  const tag = node.type === "element" ? node.tagName : "";
  const inside = { cell: cell || tag === "td" || tag === "th", code: code || tag === "code" };
  if (node.type === "element" && inside.cell && inside.code) {
    node.children = node.children.flatMap((child) => (child.type === "text" ? wrapLong(child.value) : [child]));
  }
  for (const child of node.children) if (!(child.type === "element" && child.properties.className?.toString() === "dt-wrap")) mark(child, inside);
};

export const rehypeTableCode = () => (tree: Root) => mark(tree, { cell: false, code: false });
