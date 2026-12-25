import { decodeXmlBytes, extractEmbeddedXml, mayBeXml } from "./pdf-attachment.ts";
import { parseEInvoiceXml } from "./read.ts";
import type { IncomingInvoice } from "./read-types.ts";

/*
 * Reads incoming e-invoices from uploaded files, including ZUGFeRD and Factur-X PDFs. Separated from read.ts so callers
 * that only parse XML do not pull in pdf-lib.
 */

export { extractEmbeddedXml } from "./pdf-attachment.ts";

function looksLikePdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/**
 * The invoice XML of an uploaded file, decoded but not parsed: the XML attachment of a PDF, or the file itself.
 * Returns null for a PDF without XML attachment, an image, or any other non-XML file.
 * Throws EInvoiceParseError for an encoding that einvoice refuses.
 */
export async function readEInvoiceXml(file: {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
}): Promise<{ xml: string; source: "zugferd" | "xrechnung" } | null> {
  const mime = file.mimeType.toLowerCase();
  // Declared as XML: do not sniff content, otherwise "%PDF-" in text would be treated as PDF
  if (mime === "application/pdf" || (!mime.includes("xml") && looksLikePdf(file.bytes))) {
    const embedded = await extractEmbeddedXml(file.bytes);
    return embedded ? { xml: embedded.xml, source: "zugferd" } : null;
  }
  if (mime.startsWith("image/")) return null;
  const xmlLike = mime.includes("xml") || file.filename.toLowerCase().endsWith(".xml");
  if (!xmlLike && !mayBeXml(file.bytes)) return null;
  return { xml: decodeXmlBytes(file.bytes), source: "xrechnung" };
}

/**
 * Reads an uploaded file as an e-invoice.
 * Returns null for a PDF without embedded invoice XML, an image, or any other non-invoice file.
 * Throws EInvoiceParseError for XML that cannot be parsed as an e-invoice.
 */
export async function readEInvoice(file: {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
}): Promise<{ invoice: IncomingInvoice; xml: string; source: "zugferd" | "xrechnung" } | null> {
  const read = await readEInvoiceXml(file);
  return read && { invoice: parseEInvoiceXml(read.xml), ...read };
}
