import { parseEInvoiceXml } from "./lesen.ts";
import type { IncomingInvoice } from "./lesen-typen.ts";
import { decodeXmlBytes, extractEmbeddedXml } from "./pdf-anhang.ts";

/*
 * Eingehende E-Rechnungen aus Dateien lesen, auch aus ZUGFeRD- und Factur-X-PDFs. Braucht node:zlib und Buffer (Bun oder
 * Node), deshalb getrennt von lesen.ts, das XML auch im Browser liest.
 */

export { extractEmbeddedXml } from "./pdf-anhang.ts";

function looksLikePdf(bytes: Uint8Array): boolean {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 1024));
  return head.includes("%PDF-");
}

/**
 * Liest eine hochgeladene Datei als E-Rechnung.
 * null: PDF ohne eingebettete Rechnungs-XML, Bild oder sonstige Datei.
 * EInvoiceParseError: XML, das sich nicht als E-Rechnung lesen lässt.
 */
export async function readEInvoice(file: {
  bytes: Uint8Array;
  mimeType: string;
  filename: string;
}): Promise<{ invoice: IncomingInvoice; xml: string; source: "zugferd" | "xrechnung" } | null> {
  const mime = file.mimeType.toLowerCase();
  // Als XML angegeben: der Inhalt entscheidet nicht, sonst wäre „%PDF-“ im Text ein PDF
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
