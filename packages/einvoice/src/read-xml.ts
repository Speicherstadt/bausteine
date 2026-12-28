import { XMLParser, XMLValidator, type X2jOptions } from "fast-xml-parser";
import { EInvoiceParseError } from "./read-tree.ts";

/*
 * The hardened XML parsing that read.ts and read-document.ts share: no DOCTYPE, only the entities XML predefines,
 * values as strings. No Node built-ins.
 */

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

const OPTIONS: X2jOptions = {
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
};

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
 * Parses XML into fast-xml-parser's tree with namespace prefixes stripped; the options keep the order of the document or the white
 * space, which read-document.ts needs.
 * Throws EInvoiceParseError on a DOCTYPE and on invalid XML.
 */
export function xmlParser(options: Pick<X2jOptions, "preserveOrder" | "trimValues"> = {}): (xml: string) => unknown {
  const parser = new XMLParser({ ...OPTIONS, ...options });
  return (xml) => {
    const source = xml.replace(/^\uFEFF/, "");
    if (hasPrologDoctype(source)) throw new EInvoiceParseError("XML with DOCTYPE declaration is not allowed");
    const valid = XMLValidator.validate(source);
    if (valid !== true) {
      throw new EInvoiceParseError(`Invalid XML (line ${valid.err.line}): ${valid.err.msg}`);
    }
    try {
      return parser.parse(source);
    } catch (error) {
      // The refused DOCTYPE (entityDecoder above) keeps its message
      if (error instanceof EInvoiceParseError) throw error;
      throw new EInvoiceParseError(`Failed to parse XML: ${(error as Error).message}`);
    }
  };
}

/** The error for XML that is neither CII nor UBL */
export function unknownDocument(rootName: string | undefined): EInvoiceParseError {
  return new EInvoiceParseError(rootName ? `Unknown XML format <${rootName}>: not an e-invoice (CII or UBL)` : "Empty XML document");
}
