/** Python-Markdown und GitHub in Astro: übersetzt die Quelle vor dem Parsen und dann den Baum. */
import type { Nodes, Root } from "mdast";
import { inlineAttributes, trailingAttributes } from "./attributes.ts";
import { transformBoxes } from "./boxes.ts";
import type { BoxTitles } from "./labels.ts";
import { imageUrl, type Page, pageUrl, rewriteHtml } from "./links.ts";
import type { Anchors } from "./slug.ts";
import { translateSource } from "./source.ts";
import { replaceSymbols, type Symbols } from "./symbols.ts";
import { escapeHtml } from "../text.ts";

export type RemarkOptions = {
  /** Unterpfad der Website, etwa "/stellwerk"; kommt vor Links und Bilder an der Wurzel */
  base?: string | undefined;
  /** Der Ordner der Quellen neben website/, Vorgabe docs */
  docsDir?: string | undefined;
  /** Kürzel wie in `languages`; das erste liegt in docs/, die weiteren in docs/<kürzel>/ */
  languages?: readonly string[] | undefined;
  /** Für `:material-…:` und Ähnliche: Name → SVG */
  symbols?: Symbols | undefined;
  /** Titel der Kästen je Sprache, sonst deutsch oder englisch */
  boxTitles?: BoxTitles | undefined;
};

/** Was davon ein Projekt in `docsConfig` angibt */
export type MarkdownOptions = Pick<RemarkOptions, "symbols" | "boxTitles"> & {
  /** Überschriften-Anker wie Python-Markdown ("ascii") oder wie pymdownx.slugs mit case=lower ("unicode") */
  anchors?: Anchors | undefined;
};

/** Sprache und Ordner aus dem Pfad der Datei hinter dem Ordner der Quellen */
const locate = (path: string, { base = "", docsDir = "docs", languages = [] }: RemarkOptions) => {
  const folder = `/${docsDir}/`;
  const at = path.lastIndexOf(folder);
  const parts = at === -1 ? [] : path.slice(at + folder.length).split("/");
  const [root = "en", ...others] = languages;
  const translated = others.find((lang) => parts.length > 1 && parts[0] === lang);
  const inside = translated ? parts.slice(1) : parts;
  const page: Page = { base: base.replace(/\/$/, ""), dir: inside.slice(0, -1).join("/"), index: inside.at(-1) === "index.md" };
  return { lang: translated ?? root, page };
};

/** Definitionen, die ein Bild meint */
const imageReferences = (node: Nodes): string[] => [
  ...(node.type === "imageReference" ? [node.identifier] : []),
  ...("children" in node ? node.children.flatMap(imageReferences) : []),
];

const visitor = (page: Page, images: Set<string>, symbols: Symbols) => {
  const visit = (node: Nodes) => {
    if (node.type === "link") node.url = pageUrl(node.url, page);
    if (node.type === "definition") node.url = (images.has(node.identifier) ? imageUrl : pageUrl)(node.url, page);
    if (node.type === "image") node.url = imageUrl(node.url, page);
    if (node.type === "html") node.value = rewriteHtml(node.value, page);
    // Vor Expressive Code, das sonst einen Codeblock daraus macht (../mermaid.ts zeichnet)
    if (node.type === "code" && node.lang === "mermaid") {
      Object.assign(node, { type: "html", value: `<pre class="mermaid not-content">${escapeHtml(node.value)}</pre>` });
    }
    if (!("children" in node)) return;
    node.children.forEach(visit);
    replaceSymbols(node, symbols);
    inlineAttributes(node);
    if (node.type === "heading" || node.type === "paragraph") trailingAttributes(node);
  };
  return visit;
};

export function remarkPythonMarkdown(this: unknown, options: RemarkOptions = {}) {
  const processor = this as { parser?: (source: string, file: unknown) => Root };
  const parse = processor.parser;
  if (!parse) throw new Error("remarkPythonMarkdown: nach remark-parse einhängen");
  processor.parser = (source, file) => parse(translateSource(source), file);
  return (tree: Root, file: { path?: string }) => {
    const { lang, page } = locate(file.path ?? "", options);
    transformBoxes(tree, { lang, titles: options.boxTitles });
    visitor(page, new Set(imageReferences(tree)), options.symbols ?? {})(tree);
  };
}
