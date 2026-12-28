import type { Element, Nodes, Root } from "hast";

/** Anker wie bisher (Python-Markdown, toc.slugify), damit geteilte Links weiter treffen. */
export const slugify = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[^\x20-\x7e\s]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "-");

const textOf = (node: Nodes): string => {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
};

const elements = (node: Nodes): Element[] => [...(node.type === "element" ? [node] : []), ...("children" in node ? node.children.flatMap(elements) : [])];

const unique = (slug: string, taken: Set<string>, number = 0): string => {
  const candidate = number ? `${slug}_${number}` : slug;
  return taken.has(candidate) ? unique(slug, taken, number + 1) : candidate;
};

export const rehypeHeadingSlugs = () => (tree: Root) => {
  const all = elements(tree);
  // Auch Anker an Links und Listenpunkten sind vergeben
  const taken = new Set(all.flatMap((element) => element.properties.id ?? []).map(String));
  all
    .filter((element) => /^h[1-6]$/.test(element.tagName) && !element.properties.id)
    .forEach((heading) => {
      const id = unique(slugify(textOf(heading)), taken);
      taken.add(id);
      heading.properties.id = id;
    });
};
