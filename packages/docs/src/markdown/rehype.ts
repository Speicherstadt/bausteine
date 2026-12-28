import type { Element, Nodes, Root } from "hast";
import { type Anchors, slugifiers, unique } from "./slug.ts";

export { slugify } from "./slug.ts";

const textOf = (node: Nodes): string => {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
};

const elements = (node: Nodes): Element[] => [...(node.type === "element" ? [node] : []), ...("children" in node ? node.children.flatMap(elements) : [])];

export const rehypeHeadingSlugs =
  ({ anchors = "ascii" }: { anchors?: Anchors | undefined } = {}) =>
  (tree: Root) => {
    const all = elements(tree);
    // Auch Anker an Links und Listenpunkten sind vergeben
    const taken = new Set(all.flatMap((element) => element.properties.id ?? []).map(String));
    all
      .filter((element) => /^h[1-6]$/.test(element.tagName) && !element.properties.id)
      .forEach((heading) => {
        const id = unique(slugifiers[anchors](textOf(heading)), taken);
        taken.add(id);
        heading.properties.id = id;
      });
  };
