import { XMLParser, XMLValidator } from "fast-xml-parser";
import { parseCii } from "./read-cii.ts";
import { EInvoiceParseError } from "./read-tree.ts";
import type { IncomingInvoice } from "./read-types.ts";
import { parseUbl } from "./read-ubl.ts";

/*
 * Reads incoming e-invoices from XML: XRechnung as CII or UBL, plus CII from ZUGFeRD 1/2 and Factur-X. Uses no Node
 * built-ins so it runs in browsers too (verified by read-browser.test.ts); files and PDFs are handled by read-pdf.ts.
 * Returns the fields accounting needs for a voucher (seller, number, dates, totals per tax rate, lines), not every
 * EN 16931 field. Amounts are exact cents; more than two decimal places on totals throw an error.
 */

export { EInvoiceParseError } from "./read-tree.ts";
export type * from "./read-types.ts";

/** Result of tryParseEInvoiceXml: parsed invoice or error message */
export type EInvoiceReadResult = { ok: true; value: IncomingInvoice } | { ok: false; error: string };

/** The entities XML predefines (XML 1.0, 5th edition, §4.6); e-invoices declare no others */
const XML_ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

/** Characters XML allows (XML 1.0, §2.2, production [2]) */
function isXmlChar(code: number): boolean {
  return (
    code === 0x9 ||
    code === 0xa ||
    code === 0xd ||
    (code >= 0x20 && code <= 0xd7ff) ||
    (code >= 0xe000 && code <= 0xfffd) ||
    (code >= 0x10000 && code <= 0x10ffff)
  );
}

/**
 * Resolves the five predefined entities and character references (XML 1.0, §4.1, production [66]). A reference to a
 * character XML 1.0 does not allow (§2.2) is dropped, also U+FFFE and U+FFFF, which fast-xml-parser's own decoder
 * kept; a reference beyond Unicode stays as written. Names XML does not define (&nbsp;, &euro;) stay as written:
 * without a DTD they are not XML.
 */
function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(
    /&(?:#x([0-9a-fA-F]+)|#([0-9]+)|(lt|gt|amp|quot|apos));/g,
    (whole, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (name) return XML_ENTITIES[name] ?? whole;
      const code = hex === undefined ? Number(dec) : Number.parseInt(hex, 16);
      if (code > 0x10ffff) return whole;
      return isXmlChar(code) ? String.fromCodePoint(code) : "";
    },
  );
}

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  trimValues: true,
  // EN 16931 e-invoices never use DTDs. The parser hands the entities of every <!DOCTYPE> it reads to addInputEntities,
  // wherever it stands, also inside an element (fast-xml-parser 5.12.1, OrderedObjParser.js, parseXml). Refusing there
  // stops internal entity expansion (OWASP XXE). A check of the whole text before parsing read processing instructions,
  // attribute values and sections like "<![x" differently from the parser and let DOCTYPEs through; hasPrologDoctype
  // checks only the prolog, for the DOCTYPEs other parsers read and this one misses.
  entityDecoder: {
    decode: decodeEntities,
    addInputEntities: () => {
      throw new EInvoiceParseError("XML with DOCTYPE declaration is not allowed");
    },
    setExternalEntities: () => {},
    reset: () => {},
    setXmlVersion: () => {},
  },
});

/**
 * What may stand in the prolog before a DOCTYPE besides white space: the XML declaration ([23]), processing instructions
 * and comments; the first two end at the first "?>"
 */
const PROLOG_MISC = [
  { open: "<?", close: "?>" },
  { open: "<!--", close: "-->" },
];

/**
 * Whether the prolog holds a DOCTYPE as XML 1.0 reads it (§2.8, production [22]): behind white space, processing
 * instructions that end at the first "?>" ([16]) and comments that end at the first "-->" ([15]). fast-xml-parser 5.12.1
 * skips quoted text in a processing instruction and can read past that "?>", so it misses a DOCTYPE there that other
 * XML parsers read, for example where the stored file is processed later. Linear: each search starts behind the last.
 */
function hasPrologDoctype(xml: string): boolean {
  let at = 0;
  for (;;) {
    while (at < xml.length && " \t\r\n".includes(xml.charAt(at))) at++;
    const misc = PROLOG_MISC.find(({ open }) => xml.startsWith(open, at));
    if (!misc) return xml.startsWith("<!DOCTYPE", at);
    const end = xml.indexOf(misc.close, at + misc.open.length);
    if (end < 0) return false;
    at = end + misc.close.length;
  }
}

/**
 * Parses an e-invoice in CII (ZUGFeRD 1/2, Factur-X, XRechnung) or UBL (Invoice, CreditNote) format.
 * Throws EInvoiceParseError on invalid XML, unknown document type, missing required field, or invalid amount.
 */
export function parseEInvoiceXml(xml: string): IncomingInvoice {
  const source = xml.replace(/^\uFEFF/, "");
  if (hasPrologDoctype(source)) throw new EInvoiceParseError("XML with DOCTYPE declaration is not allowed");
  const valid = XMLValidator.validate(source);
  if (valid !== true) {
    throw new EInvoiceParseError(`Invalid XML (line ${valid.err.line}): ${valid.err.msg}`);
  }
  let tree: Record<string, unknown>;
  try {
    tree = parser.parse(source) as Record<string, unknown>;
  } catch (error) {
    // The refused DOCTYPE (entityDecoder above) keeps its message
    if (error instanceof EInvoiceParseError) throw error;
    throw new EInvoiceParseError(`Failed to parse XML: ${(error as Error).message}`);
  }
  const rootName = Object.keys(tree).find((key) => !key.startsWith("?") && !key.startsWith("#"));
  const root = rootName ? tree[rootName] : undefined;
  switch (rootName) {
    case "CrossIndustryInvoice":
    case "CrossIndustryDocument":
      return finish(parseCii(root));
    case "Invoice":
    case "CreditNote":
      return finish(parseUbl(root, rootName === "CreditNote"));
    default:
      throw new EInvoiceParseError(rootName ? `Unknown XML format <${rootName}>: not an e-invoice (CII or UBL)` : "Empty XML document");
  }
}

/** Like parseEInvoiceXml, returning an EInvoiceParseError message as a value instead of throwing */
export function tryParseEInvoiceXml(xml: string): EInvoiceReadResult {
  try {
    return { ok: true, value: parseEInvoiceXml(xml) };
  } catch (error) {
    if (error instanceof EInvoiceParseError) return { ok: false, error: error.message };
    throw error;
  }
}

/** Negates amounts on credit notes */
function finish(invoice: IncomingInvoice): IncomingInvoice {
  if (!invoice.isCreditNote) return invoice;
  const neg = (value: number) => -value || 0;
  return {
    ...invoice,
    taxes: invoice.taxes.map((t) => ({ ...t, base: neg(t.base), tax: neg(t.tax) })),
    net: neg(invoice.net),
    tax: neg(invoice.tax),
    gross: neg(invoice.gross),
    duePayable: neg(invoice.duePayable),
    lines: invoice.lines.map((line) => ({ ...line, net: neg(line.net) })),
  };
}
