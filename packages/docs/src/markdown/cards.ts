/**
 * Eine Tabelle ohne Kopf, deren Zeilen je mit genau einem Link beginnen, wird zu Karten. Im Markdown
 * bleibt sie eine Tabelle, damit sie auch auf GitHub lesbar ist.
 */
import type { Element, ElementContent, Nodes, Root } from "hast";
import { fromHtml } from "hast-util-from-html";

/** Seite → SVG, etwa { mail: Mail } mit Mail aus lucide-static */
export type CardIcons = Record<string, string>;

const isElement = (node: Nodes): node is Element => node.type === "element";

const all = (node: Nodes, tag: string): Element[] => [
  ...(isElement(node) && node.tagName === tag ? [node] : []),
  ...("children" in node ? node.children.flatMap((child) => all(child, tag)) : []),
];

const textOf = (node: Nodes): string => {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
};

const element = (tagName: string, className: string, children: ElementContent[]): Element => ({
  type: "element",
  tagName,
  properties: { className: [className] },
  children,
});

const linkIn = (cell: Element | undefined) => {
  const [link, ...others] = cell ? all(cell, "a") : [];
  return link && !others.length && textOf(link).trim() === textOf(cell!).trim() ? link : undefined;
};

const iconFor = (link: Element, icons: CardIcons): ElementContent[] => {
  const page = /([\w-]+)\.(?:md|html)/.exec(String(link.properties.href))?.[1] ?? "";
  const icon = icons[page];
  if (!icon) return [];
  const [svg] = all(fromHtml(icon, { fragment: true }), "svg");
  return svg
    ? [
        {
          ...svg,
          properties: { ...svg.properties, className: ["dt-card-icon"], ariaHidden: "true" },
        },
      ]
    : [];
};

const cardsOf = (table: Element, icons: CardIcons): Element | undefined => {
  if (all(table, "th").some((cell) => textOf(cell).trim())) return;
  const rows = all(table, "tr")
    .map((row) => all(row, "td"))
    .filter((cells) => cells.length);
  const cards = rows.flatMap(([title, ...rest]) => {
    const link = linkIn(title);
    if (!link) return [];
    return element("li", "dt-card", [
      ...iconFor(link, icons),
      element("div", "dt-card-title", title!.children),
      ...rest.map((cell) => element("div", "dt-card-text", cell.children)),
    ]);
  });
  return rows.length && cards.length === rows.length ? element("ul", "dt-cards", cards) : undefined;
};

export const rehypeCards =
  (icons: CardIcons = {}) =>
  (tree: Root) => {
    const visit = (node: Nodes) => {
      if (!("children" in node)) return;
      node.children.forEach((child, index) => {
        const cards = isElement(child) && child.tagName === "table" && cardsOf(child, icons);
        if (cards) node.children[index] = cards;
        else visit(child);
      });
    };
    visit(tree);
  };
