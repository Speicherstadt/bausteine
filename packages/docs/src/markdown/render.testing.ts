/**
 * Für die Tests: die Verarbeitung wie beim Bauen. Die Kästen rendert dort Starlight; hier genügt ein
 * <aside> mit Typ und Titel.
 */
import { createMarkdownProcessor } from "@astrojs/markdown-remark";
import type { Nodes, Root } from "mdast";
import { rehypeHeadingSlugs } from "./rehype.ts";
import { type RemarkOptions, remarkPythonMarkdown } from "./remark.ts";

const asides = () => (tree: Root) => {
  const visit = (node: Nodes) => {
    const directive = node as unknown as { type: string; name: string; data?: object };
    if (directive.type === "containerDirective") directive.data = { hName: "aside", hProperties: { dataVariant: directive.name } };
    if ("children" in node) node.children.forEach(visit);
  };
  visit(tree);
};

export const renderer = async (options: RemarkOptions = {}) => {
  const processor = await createMarkdownProcessor({
    remarkPlugins: [[remarkPythonMarkdown, options], asides],
    rehypePlugins: [rehypeHeadingSlugs],
    smartypants: false,
    syntaxHighlight: false,
  });
  // Ohne die Zeilenumbrüche zwischen Tags: Sie hängen daran, wie ein Block entstanden ist
  return async (source: string, path?: string) =>
    (await processor.render(source, path ? { fileURL: new URL(`file://${path}`) } : {})).code.replace(/>\n</g, "><");
};
