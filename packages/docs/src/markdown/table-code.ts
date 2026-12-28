/**
 * Code in Tabellen darf am Handy nur dort umbrechen, wo ein Wort über 14 Zeichen lang ist (`dt-wrap`, styles/content.css):
 * Dürfte jedes, zerfielen kurze Wörter in schmalen Spalten in einzelne Buchstaben. CSS zählt keine Zeichen, also tut es
 * der Build. Geprüfter Code heißt `dt-code`; rohes HTML kommt hier nur als Text an und behält die alte Regel.
 */
import type { ElementContent, Nodes, Root } from "hast";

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
  if (node.type === "element" && cell && tag === "code") node.properties.className = [...[node.properties.className ?? []].flat().map(String), "dt-code"];
  const inside = { cell: cell || tag === "td" || tag === "th", code: code || tag === "code" };
  // Erst die Kinder, dann der eigene Text: die neuen Spannen brauchen keinen Durchgang
  for (const child of node.children) mark(child, inside);
  if (node.type === "element" && inside.cell && inside.code) {
    node.children = node.children.flatMap((child) => (child.type === "text" ? wrapLong(child.value) : [child]));
  }
};

export const rehypeTableCode = () => (tree: Root) => mark(tree, { cell: false, code: false });
