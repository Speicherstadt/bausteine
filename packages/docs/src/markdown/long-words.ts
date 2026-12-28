/**
 * Lange Wörter bekommen am Handy eigene Regeln (styles/content.css), beide brauchen den Build, weil CSS keine Wörter
 * zählt:
 * - Code in Tabellen: nur Wörter über 14 Zeichen (`dt-wrap`) dürfen umbrechen. Dürfte jedes, zerfielen kurze in schmalen
 *   Spalten in einzelne Buchstaben.
 * - Überschriften: ein Wort über 12 Zeichen (`dt-word`) rückt als Ganzes in die nächste Zeile und wird erst mit
 *   Trennstrich getrennt, wenn es auch dort nicht passt. `hyphens: auto` allein trennte schon, um eine Zeile zu füllen.
 */
import type { ElementContent, Nodes, Root } from "hast";

/** `parts` trennt den Text; die Trenner bleiben eigene Stücke, damit er derselbe bleibt */
const wrapLong = (text: string, { parts, longer, name }: { parts: RegExp; longer: number; name: string }): ElementContent[] =>
  text
    .split(parts)
    .filter(Boolean)
    .map((value) =>
      value.length > longer && value.trim()
        ? { type: "element", tagName: "span", properties: { className: [name] }, children: [{ type: "text", value }] }
        : { type: "text", value },
    );

const CODE = { parts: /(\s+)/, longer: 14, name: "dt-wrap" };
// An Bindestrich und Schrägstrich darf schon der Browser trennen
const HEADING = { parts: /(\s+|[-/])/, longer: 12, name: "dt-word" };

type Where = { cell: boolean; code: boolean; heading: boolean };

const ruleFor = ({ cell, code, heading }: Where) => {
  if (cell && code) return CODE;
  return heading && !code ? HEADING : undefined;
};

const mark = (node: Nodes, where: Where) => {
  if (!("children" in node)) return;
  const tag = node.type === "element" ? node.tagName : "";
  const inside = { cell: where.cell || tag === "td" || tag === "th", code: where.code || tag === "code", heading: where.heading || /^h[1-4]$/.test(tag) };
  const rule = ruleFor(inside);
  const added = new Set<Nodes>();
  if (node.type === "element" && rule) {
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text") return [child];
      const pieces = wrapLong(child.value, rule);
      for (const piece of pieces) added.add(piece);
      return pieces;
    });
  }
  for (const child of node.children) if (!added.has(child)) mark(child, inside);
};

export const rehypeLongWords = () => (tree: Root) => mark(tree, { cell: false, code: false, heading: false });
