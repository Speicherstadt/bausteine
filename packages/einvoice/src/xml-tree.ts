/*
 * Minimal XML tree for e-invoices (CII and UBL): elements in fixed order, indented with tabs matching the XML Haben
 * produced with @e-invoice-eu/core until #734. Missing parts (null, undefined, false) are omitted.
 */

export interface XmlElement {
  name: string;
  attributes: Record<string, string>;
  /** Text or child elements; an element with neither serializes as <name/> */
  content: string | XmlElement[];
}

/** Undefined attributes are omitted */
type Attributes = Record<string, string | undefined>;

function definedAttributes(attributes: Attributes): Record<string, string> {
  return Object.fromEntries(Object.entries(attributes).filter((e): e is [string, string] => e[1] !== undefined));
}

type Part = XmlElement | null | undefined | false | "";

/** Element with children; empty if no children are present */
export function el(name: string, children: Part[], attributes: Attributes = {}): XmlElement {
  return { name, attributes: definedAttributes(attributes), content: children.filter((c): c is XmlElement => Boolean(c)) };
}

/** Element with text; omitted if value is undefined, null, or "" */
export function txt(name: string, value: string | number | null | undefined, attributes: Attributes = {}): XmlElement | null {
  if (value === undefined || value === null || value === "") return null;
  return { name, attributes: definedAttributes(attributes), content: String(value) };
}

/** Emits an element only if it has at least one child */
export function elIf(name: string, children: Part[], attributes: Attributes = {}): XmlElement | null {
  const element = el(name, children, attributes);
  return element.content.length > 0 ? element : null;
}

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, "&quot;");
}

function serialize(element: XmlElement, depth: number): string {
  const indent = "\t".repeat(depth);
  const attributes = Object.entries(element.attributes)
    .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
    .join("");
  const open = `${indent}<${element.name}${attributes}`;
  if (typeof element.content === "string") return `${open}>${escapeText(element.content)}</${element.name}>`;
  if (element.content.length === 0) return `${open}/>`;
  const children = element.content.map((child) => serialize(child, depth + 1)).join("\n");
  return `${open}>\n${children}\n${indent}</${element.name}>`;
}

/** Document with XML declaration and no trailing newline */
export function xmlDocument(root: XmlElement): string {
  return `<?xml version="1.0" encoding="utf-8"?>\n${serialize(root, 0)}`;
}
