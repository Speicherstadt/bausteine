import type { Nodes, Parent, Root } from "mdast";
import { translateSource } from "./source.ts";

/**
 * Attributlisten von Python-Markdown (attr_list): `{ #anker }`, `{ .klasse width="260" }` hinter
 * einem Link, einem Bild, einer Überschrift oder am Ende eines Absatzes.
 */
const ATTRIBUTES = String.raw`\{:?((?:\s*(?:[#.][\w-]+|[\w-]+="[^"]*"))+)\s*\}`;
const LEADING = new RegExp(`^${ATTRIBUTES}`);
const TRAILING_HEADING = new RegExp(String.raw`\s*${ATTRIBUTES}\s*$`);
const TRAILING_LINE = new RegExp(String.raw`(?:^|\n)\s*${ATTRIBUTES}\s*$`);

export const parseAttributes = (list: string) => {
  const tokens = [...list.matchAll(/([#.])([\w-]+)|([\w-]+)="([^"]*)"/g)];
  const classes = tokens.filter((token) => token[1] === ".").map((token) => token[2]);
  return Object.fromEntries([
    ...(classes.length ? [["className", classes]] : []),
    ...tokens.filter((token) => token[1] !== ".").map((token) => (token[1] === "#" ? ["id", token[2]] : [token[3], token[4]])),
  ]);
};

const addProperties = (node: Nodes, list: string) => {
  const data = (node.data ?? {}) as { hProperties?: object };
  node.data = { ...data, hProperties: { ...data.hProperties, ...parseAttributes(list) } } as never;
};

const inline = (parent: Parent) =>
  parent.children.forEach((child, at) => {
    const previous = parent.children[at - 1] as Nodes | undefined;
    if (child.type !== "text" || (previous?.type !== "link" && previous?.type !== "image")) return;
    const text = child as { value: string };
    const match = text.value.match(LEADING);
    if (!match) return;
    addProperties(previous, match[1] ?? "");
    text.value = text.value.slice(match[0].length);
  });

const trailing = (node: Parent & Nodes) => {
  const last = node.children.at(-1);
  if (last?.type !== "text") return;
  const pattern = node.type === "heading" ? TRAILING_HEADING : TRAILING_LINE;
  const match = (last as { value: string }).value.match(pattern);
  if (!match) return;
  addProperties(node, match[1] ?? "");
  (last as { value: string }).value = (last as { value: string }).value.slice(0, match.index);
};

/** https:…, /pfad und #anker */
const isAbsolute = (url: string) => /^([a-z][a-z+.-]*:|\/|#)/i.test(url);

/** `seite.md#anker` → `seite.html#anker`; ein Bild neben den Seiten in docs/ liegt an der Wurzel. */
export const pageUrl = (url: string) => (isAbsolute(url) ? url : url.replace(/\.md(?=#|$)/, ".html"));

export const imageUrl = (url: string) => (isAbsolute(url) ? url : `/${url.replace(/^(\.{1,2}\/)+/, "")}`);

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const visit = (node: Nodes) => {
  if (node.type === "link" || node.type === "definition") node.url = pageUrl(node.url);
  if (node.type === "image") node.url = imageUrl(node.url);
  // Vor Expressive Code, das sonst einen Codeblock daraus macht (../mermaid.ts zeichnet)
  if (node.type === "code" && node.lang === "mermaid") {
    Object.assign(node, {
      type: "html",
      value: `<pre class="mermaid not-content">${escapeHtml(node.value)}</pre>`,
    });
  }
  if (!("children" in node)) return;
  inline(node);
  if (node.type === "heading" || node.type === "paragraph") trailing(node);
  node.children.forEach(visit);
};

/** Übersetzt die Quelle, bevor sie geparst wird, und dann den Baum. */
export function remarkPythonMarkdown(this: unknown) {
  const processor = this as { parser?: (source: string, file: unknown) => Root };
  const parse = processor.parser;
  if (!parse) throw new Error("remarkPythonMarkdown: nach remark-parse einhängen");
  processor.parser = (source, file) => parse(translateSource(source), file);
  return (tree: Root) => visit(tree);
}
