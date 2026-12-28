/**
 * Attributlisten von Python-Markdown (attr_list): `{ #anker }`, `{ .klasse width="260" target=_blank }`
 * hinter einem Link, einem Bild, einer Hervorhebung, an einer Überschrift oder am Ende eines Absatzes.
 */
import type { Nodes, Parent } from "mdast";

// Ein Wert ohne Anführungszeichen reicht bis zum Leerraum (Lookahead): Sonst ließe sich „a=a=a=“ auf beliebig viele
// Arten teilen, und eine Zeile ohne „}“ hielte den Build an
export const ATTRIBUTES = String.raw`\{:?((?:\s*(?:[#.][\w-]+|[\w-]+=(?:"[^"]*"|'[^']*'|[^\s"'{}]+(?![^\s"'{}]))))+)\s*\}`;
const LEADING = new RegExp(`^${ATTRIBUTES}`);
const TRAILING_HEADING = new RegExp(String.raw`\s*${ATTRIBUTES}\s*$`);
const TRAILING_LINE = new RegExp(String.raw`(?:^|\n)\s*${ATTRIBUTES}\s*$`);
const INLINE = new Set(["link", "image", "strong", "emphasis"]);

export const parseAttributes = (list: string): Record<string, string | string[]> => {
  const tokens = [...list.matchAll(/([\w-]+)=(?:"([^"]*)"|'([^']*)'|([^\s"'{}]+))|([#.])([\w-]+)/g)];
  const classes = tokens.filter((token) => token[5] === ".").map((token) => token[6] ?? "");
  return Object.fromEntries([
    ...(classes.length ? [["className", classes]] : []),
    ...tokens.filter((token) => token[5] !== ".").map((token) => (token[5] === "#" ? ["id", token[6]] : [token[1], token[2] ?? token[3] ?? token[4]])),
  ]);
};

const addProperties = (node: Nodes, list: string) => {
  const data = (node.data ?? {}) as { hProperties?: object };
  node.data = { ...data, hProperties: { ...data.hProperties, ...parseAttributes(list) } } as never;
};

export const inlineAttributes = (parent: Parent) =>
  parent.children.forEach((child, at) => {
    const previous = parent.children[at - 1] as Nodes | undefined;
    if (child.type !== "text" || !previous || !INLINE.has(previous.type)) return;
    const text = child as { value: string };
    const match = text.value.match(LEADING);
    if (!match) return;
    addProperties(previous, match[1] ?? "");
    text.value = text.value.slice(match[0].length);
  });

export const trailingAttributes = (node: Parent & Nodes) => {
  const last = node.children.at(-1);
  if (last?.type !== "text") return;
  const pattern = node.type === "heading" ? TRAILING_HEADING : TRAILING_LINE;
  const match = (last as { value: string }).value.match(pattern);
  if (!match) return;
  addProperties(node, match[1] ?? "");
  (last as { value: string }).value = (last as { value: string }).value.slice(0, match.index);
};
