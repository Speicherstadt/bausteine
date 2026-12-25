import { CII_RULES } from "./read-document-cii.ts";
import { applyRule, childValue, type DocumentElement, type Rule } from "./read-document-rules.ts";
import { ublRules } from "./read-document-ubl.ts";
import { unknownDocument, xmlParser } from "./read-xml.ts";

/*
 * Reads an e-invoice completely, for showing it: every element and attribute as the XML holds it, with the business terms
 * of EN 16931-1. Unlike read.ts nothing is converted, no sign is flipped and no field is required. Uses no Node
 * built-ins; files and PDFs are handled by readEInvoiceXml in read-pdf.ts.
 */

export type { DocumentElement } from "./read-document-rules.ts";
export { EInvoiceParseError } from "./read-tree.ts";

/** A supporting document (BG-24). Everything here is the sender's claim: check the MIME type and filename before use */
export interface DocumentAttachment {
  /** BT-122 */
  id?: string;
  /** BT-123 */
  description?: string;
  filename?: string;
  mimeType?: string;
  /** BT-125, decoded; absent if the document embeds none or it is not Base64 */
  content?: Uint8Array;
  /** BT-124; einvoice does not fetch it */
  uri?: string;
}

export interface EInvoiceDocument {
  syntax: "cii" | "ubl";
  root: DocumentElement;
  attachments: DocumentAttachment[];
}

// Untrimmed: the parser would trim each part of a text that CDATA splits and join them without the space between
const parseOrdered = xmlParser({ preserveOrder: true, trimValues: false });

/** An entry of fast-xml-parser's preserveOrder tree: one element name or #text, and ":@" for its attributes */
type Entry = { [name: string]: unknown; ":@"?: Record<string, unknown> };

const isElement = (entry: Entry) => Object.keys(entry).some((key) => key !== ":@" && key !== "#text" && !key.startsWith("?"));

function toElement(entry: Entry): DocumentElement {
  const name = Object.keys(entry).find((key) => key !== ":@") as string;
  const content = entry[name] as Entry[];
  const texts = content.flatMap((child) => (Object.hasOwn(child, "#text") ? [String(child["#text"])] : []));
  const attributes = Object.entries(entry[":@"] ?? {}).map(([key, value]) => [key.replace(/^@_/, ""), String(value)]);
  const value = texts.join("").trim();
  return {
    name,
    ...(value ? { value } : {}),
    attributes: Object.fromEntries(attributes),
    children: content.filter(isElement).map(toElement),
  };
}

function rulesFor(root: DocumentElement): { syntax: "cii" | "ubl"; rules: Rule | undefined } {
  switch (root.name) {
    case "CrossIndustryInvoice":
      return { syntax: "cii", rules: CII_RULES };
    case "CrossIndustryDocument":
      return { syntax: "cii", rules: undefined };
    case "Invoice":
    case "CreditNote":
      return { syntax: "ubl", rules: ublRules(root) };
    default:
      throw unknownDocument(root.name);
  }
}

/** Throws EInvoiceParseError on a DOCTYPE, invalid XML and documents that are neither CII nor UBL */
export function readEInvoiceDocument(xml: string): EInvoiceDocument {
  const entry = (parseOrdered(xml) as Entry[]).find(isElement);
  if (!entry) throw unknownDocument(undefined);
  const root = toElement(entry);
  const { syntax, rules } = rulesFor(root);
  if (rules) applyRule(root, rules);
  return { syntax, root, attachments: attachmentsOf(root) };
}

/** The BG-24 groups of the document; they stand in the header, never in lines */
function attachmentsOf(element: DocumentElement): DocumentAttachment[] {
  if (element.term === "BG-24") return [attachment(element)];
  return element.children.flatMap(attachmentsOf);
}

/** The element and everything below it, one by one: a list per level multiplies the memory with the nesting of the sender */
function* descendants(element: DocumentElement): Generator<DocumentElement> {
  yield element;
  for (const child of element.children) yield* descendants(child);
}

/** The first element of each term below a reference */
function firstByTerm(reference: DocumentElement): Map<string, DocumentElement> {
  const found = new Map<string, DocumentElement>();
  for (const element of descendants(reference)) {
    if (element.term && !found.has(element.term)) found.set(element.term, element);
  }
  return found;
}

function attachment(reference: DocumentElement): DocumentAttachment {
  const parts = firstByTerm(reference);
  const binary = parts.get("BT-125");
  const bytes = decodeBase64(binary?.value);
  return defined({
    id: childValue(reference, "IssuerAssignedID") ?? childValue(reference, "ID"),
    description: parts.get("BT-123")?.value,
    filename: binary?.attributes.filename,
    mimeType: binary?.attributes.mimeCode,
    content: bytes,
    uri: parts.get("BT-124")?.value,
  });
}

const defined = <T extends object>(object: T): T => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as T;

/** Base64 (xs:base64Binary), white space allowed; undefined if it is none */
function decodeBase64(value: string | undefined): Uint8Array | undefined {
  if (value === undefined) return undefined;
  try {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    return undefined;
  }
}
