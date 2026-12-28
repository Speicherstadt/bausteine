/**
 * Aus Zitaten mit Marker werden Kästen: die Hinweise von GitHub (`> [!NOTE]`, mit Titel und `+`/`-`
 * wie pymdownx.quotes) und die Marker aus source.ts. Hinweise rendert Starlight (`:::note` als Baum),
 * Aufklappbares wird <details>, Tabs werden Blöcke, aus denen client/tabs.ts eine Leiste baut.
 */
import type { Blockquote, Nodes, Paragraph, Parent, PhrasingContent, Text } from "mdast";
import { type BoxKind, type BoxTitles, kindNames, kindOf, titleOf, variantOf } from "./labels.ts";

export type BoxContext = { lang: string; titles?: BoxTitles | undefined };

const MARKER = /^\[!(!?)([\w-]+)\]([-+!=]?)[ \t]*/;

const element = (hName: string, children: unknown[], hProperties: object = {}) =>
  ({ type: "paragraph", data: { hName, hProperties }, children }) as unknown as Paragraph;

/** Die erste Zeile ist der Titel, der Rest des Absatzes gehört zum Inhalt */
const splitFirstLine = (children: PhrasingContent[]): [PhrasingContent[], PhrasingContent[]] => {
  const at = children.findIndex((child) => child.type === "break" || (child.type === "text" && child.value.includes("\n")));
  const node = children[at];
  if (!node) return [children, []];
  if (node.type !== "text") return [children.slice(0, at), children.slice(at + 1)];
  const [first = "", ...rest] = node.value.split("\n");
  const text = (value: string): Text[] => (value ? [{ type: "text", value }] : []);
  return [
    [...children.slice(0, at), ...text(first)],
    [...text(rest.join("\n")), ...children.slice(at + 1)],
  ];
};

type Quote = { internal: boolean; name: string; flag: string; title: PhrasingContent[]; body: Nodes[] };

const read = (quote: Blockquote): Quote | undefined => {
  const [first, ...others] = quote.children;
  const start = first?.type === "paragraph" ? first.children[0] : undefined;
  const match = start?.type === "text" ? start.value.match(MARKER) : null;
  if (!first || !match || start?.type !== "text") return;
  const [marker, internal, name = "", flag = ""] = match;
  const rest = start.value.slice(marker.length);
  const [title, body] = splitFirstLine([...(rest ? [{ type: "text", value: rest } as Text] : []), ...(first as Paragraph).children.slice(1)]);
  const paragraph: Nodes[] = body.length ? [{ type: "paragraph", children: body }] : [];
  return { internal: internal === "!", name: name.toLowerCase(), flag, title, body: [...paragraph, ...others] };
};

const boxKind = ({ internal, name }: Quote): BoxKind | undefined => {
  const kind = kindOf(name);
  if (!kind && internal) throw new Error(`${name}: unbekannter Typ eines Kastens (${kindNames()})`);
  return kind;
};

const box = (quote: Quote, kind: BoxKind, { lang, titles }: BoxContext): Nodes => {
  const title = quote.title.length ? quote.title : [{ type: "text", value: titleOf(kind, lang, titles) } as Text];
  const variant = variantOf(kind, !quote.internal);
  if (quote.internal && quote.flag === "=") {
    // Starlights Kasten hat immer einen Titel, deshalb selbst gebaut; der Name bleibt für Vorleser
    const content = element("div", quote.body, { className: ["starlight-aside__content"] });
    return element("aside", [content], { className: ["starlight-aside", `starlight-aside--${variant}`], ariaLabel: titleOf(kind, lang, titles) });
  }
  if (quote.flag === "+" || quote.flag === "-") {
    const properties = { className: ["dt-details", `dt-details--${variant}`], open: quote.flag === "+" };
    return element("details", [element("summary", title), ...quote.body], properties);
  }
  const label = { type: "paragraph", data: { directiveLabel: true }, children: title };
  return { type: "containerDirective", name: variant, attributes: {}, children: [label, ...quote.body] } as unknown as Nodes;
};

const transform = (node: Nodes, context: BoxContext): Nodes => {
  if ("children" in node) group(node, context);
  if (node.type !== "blockquote") return node;
  const quote = read(node);
  if (!quote || (quote.internal && quote.name === "tab")) return node;
  const kind = boxKind(quote);
  return kind ? box(quote, kind, context) : node;
};

const tabOf = (node: Nodes | undefined) => {
  const quote = node?.type === "blockquote" ? read(node) : undefined;
  return quote?.internal && quote.name === "tab" ? quote : undefined;
};

const panel = ({ title, body }: Quote) => element("div", [element("p", title, { className: ["dt-tab-title"] }), ...body], { className: ["dt-tab"] });

/** Aufeinanderfolgende Tabs bilden eine Gruppe */
const group = (parent: Parent, context: BoxContext) => {
  const children: Nodes[] = [];
  let tabs: Paragraph | undefined;
  for (const child of parent.children as Nodes[]) {
    const node = transform(child, context);
    const tab = tabOf(node);
    if (!tab) {
      tabs = undefined;
      children.push(node);
    } else if (tabs && tab.flag !== "!") tabs.children.push(panel(tab) as never);
    else {
      tabs = element("div", [panel(tab)], { className: ["dt-tabs"] });
      children.push(tabs);
    }
  }
  parent.children = children as Parent["children"];
};

export const transformBoxes = (tree: Parent, context: BoxContext) => group(tree, context);
