import { decodeXmlBytes, extractEmbeddedXml } from "./pdf-attachment.ts";
import { parseEInvoiceXml } from "./read.ts";
import type { IncomingInvoice } from "./read-types.ts";

/*
 * Reads incoming e-invoices from uploaded files, including ZUGFeRD and Factur-X PDFs. Requires node:zlib and Buffer
 * (Bun or Node), therefore separated from read.ts which also runs in browsers.
 */

export { extractEmbeddedXml } from "./pdf-attachment.ts";

function looksLikePdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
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
  const mime = file.mimeType.toLowerCase();
  // Declared as XML: do not sniff content, otherwise "%PDF-" in text would be treated as PDF
  if (mime === "application/pdf" || (!mime.includes("xml") && looksLikePdf(file.bytes))) {
    const embedded = await extractEmbeddedXml(file.bytes);
    if (!embedded) return null;
    return { invoice: parseEInvoiceXml(embedded.xml), xml: embedded.xml, source: "zugferd" };
  }
  if (mime.startsWith("image/")) return null;
  const xmlLike = mime.includes("xml") || file.filename.toLowerCase().endsWith(".xml");
  const xml = decodeXmlBytes(file.bytes);
  if (!xmlLike && !xml.trimStart().startsWith("<")) return null;
  return { invoice: parseEInvoiceXml(xml), xml, source: "xrechnung" };
}
