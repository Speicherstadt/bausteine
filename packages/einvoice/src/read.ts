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

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  trimValues: true,
  // also decodes numeric character references (&#252;)
  htmlEntities: true,
});

/**
 * Removes CDATA sections and comments in one pass, in document order: whichever opening comes first ends at its own
 * closing, so a "<![CDATA[" inside a comment cannot swallow the markup after the comment (a DOCTYPE hid there). Uses
 * indexOf, not a regular expression with a lazy `[\s\S]*?`, which takes quadratic time for many openings without an
 * end (400 KB took seconds). An opening without an end removes the rest.
 */
function withoutCdataAndComments(xml: string): string {
  const kept: string[] = [];
  let at = 0;
  let comment = xml.indexOf("<!--");
  let cdata = xml.indexOf("<![CDATA[");
  while (comment >= 0 || cdata >= 0) {
    const isComment = cdata < 0 || (comment >= 0 && comment < cdata);
    const [start, open, close] = isComment ? [comment, "<!--", "-->"] : [cdata, "<![CDATA[", "]]>"];
    kept.push(xml.slice(at, start));
    const end = xml.indexOf(close, start + open.length);
    if (end < 0) return kept.join("");
    at = end + close.length;
    // Search again only behind the end, so every part of the text is searched once
    if (comment >= 0 && comment < at) comment = xml.indexOf("<!--", at);
    if (cdata >= 0 && cdata < at) cdata = xml.indexOf("<![CDATA[", at);
  }
  kept.push(xml.slice(at));
  return kept.join("");
}

/**
 * Parses an e-invoice in CII (ZUGFeRD 1/2, Factur-X, XRechnung) or UBL (Invoice, CreditNote) format.
 * Throws EInvoiceParseError on invalid XML, unknown document type, missing required field, or invalid amount.
 */
export function parseEInvoiceXml(xml: string): IncomingInvoice {
  const source = xml.replace(/^\uFEFF/, "");
  // EN 16931 e-invoices never use DTDs; rejecting <!DOCTYPE> prevents internal DTD entity expansion (OWASP XXE).
  // Strip CDATA and comments first to avoid false positives, and do not require whitespace after DOCTYPE because
  // fast-xml-parser accepts <!DOCTYPEInvoice [...]>.
  if (/<!DOCTYPE/i.test(withoutCdataAndComments(source))) {
    throw new EInvoiceParseError("XML with DOCTYPE declaration is not allowed");
  }
  const valid = XMLValidator.validate(source);
  if (valid !== true) {
    throw new EInvoiceParseError(`Invalid XML (line ${valid.err.line}): ${valid.err.msg}`);
  }
  let tree: Record<string, unknown>;
  try {
    tree = parser.parse(source) as Record<string, unknown>;
  } catch (error) {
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
