/** `:material-…:`, `:octicons-…:` und Ähnliche als SVG, die das Projekt je Name angibt. */
import type { Html, Parent, PhrasingContent } from "mdast";
import { ATTRIBUTES, parseAttributes } from "./attributes.ts";
import { escapeHtml } from "../text.ts";

/** Name ohne Doppelpunkte → SVG, etwa { "material-bug-outline": "<svg …>" } */
export type Symbols = Readonly<Record<string, string>>;

const SYMBOL = new RegExp(String.raw`:((?:material|octicons|fontawesome|simple)-[\w-]+):(?:${ATTRIBUTES})?`, "g");

const symbolHtml = (name: string, list: string, symbols: Symbols): Html => {
  const svg = Object.hasOwn(symbols, name) ? symbols[name] : undefined;
  if (!svg) throw new Error(`:${name}: kein Symbol dafür in der Option symbols`);
  const { className = [], ...others } = parseAttributes(list);
  const named = "title" in others || "aria-label" in others;
  const attributes = Object.entries({
    class: ["dt-icon", ...className].join(" "),
    ...(named ? { role: "img" } : { "aria-hidden": "true" }),
    ...others,
  }).map(([key, value]) => ` ${key}="${escapeHtml(String(value))}"`);
  return { type: "html", value: `<span${attributes.join("")}>${svg}</span>` };
};

const split = (value: string, symbols: Symbols): PhrasingContent[] => {
  const parts: PhrasingContent[] = [];
  let end = 0;
  for (const match of value.matchAll(SYMBOL)) {
    if (match.index > end) parts.push({ type: "text", value: value.slice(end, match.index) });
    parts.push(symbolHtml(match[1] ?? "", match[2] ?? "", symbols));
    end = match.index + match[0].length;
  }
  if (end < value.length) parts.push({ type: "text", value: value.slice(end) });
  return parts;
};

export const replaceSymbols = (parent: Parent, symbols: Symbols) => {
  const children = parent.children as PhrasingContent[];
  parent.children = children.flatMap((child) => (child.type === "text" ? split(child.value, symbols) : [child]));
};
