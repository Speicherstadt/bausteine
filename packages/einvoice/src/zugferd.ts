import { AFRelationship, decodePDFRawStream, PDFContext, PDFDict, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { decodePdfStreamCapped, MAX_EMBEDDED_BYTES } from "./pdf-attachment.ts";

/*
 * ZUGFeRD/Factur-X: embeds CII as factur-x.xml in PDF/A-3 (Factur-X 1.07 / ZUGFeRD 2.3, "Hybrid PDF"). The visual PDF
 * (from Typst in Haben) is already PDF/A-3b with XMP; this adds the attachment with AFRelationship "Alternative"
 * (/AF in the catalog) and the Factur-X XMP metadata plus the extension schema required by PDF/A for custom namespaces.
 */

const FX_NAMESPACE = "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#";
export const FACTUR_X_FILENAME = "factur-x.xml";

/** Extension schema for fx (PDF/A-3, ISO 19005-3, 6.6.2.3), as required by the Factur-X specification */
const FX_SCHEMA = [
  '<rdf:li rdf:parseType="Resource">',
  "<pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>",
  `<pdfaSchema:namespaceURI>${FX_NAMESPACE}</pdfaSchema:namespaceURI>`,
  "<pdfaSchema:prefix>fx</pdfaSchema:prefix>",
  "<pdfaSchema:property><rdf:Seq>",
  ...[
    ["DocumentFileName", "The name of the embedded XML document"],
    ["DocumentType", "The type of the hybrid document in capital letters, e.g. INVOICE or ORDER"],
    ["Version", "The actual version of the standard applying to the embedded XML document"],
    ["ConformanceLevel", "The conformance level of the embedded XML document"],
  ].map(
    ([name, description]) =>
      `<rdf:li rdf:parseType="Resource"><pdfaProperty:name>${name}</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>${description}</pdfaProperty:description></rdf:li>`,
  ),
  "</rdf:Seq></pdfaSchema:property>",
  "</rdf:li>",
].join("");

/** Factur-X metadata: EN 16931 profile, version 1.0 */
const FX_DESCRIPTION = [
  `<rdf:Description rdf:about="" xmlns:fx="${FX_NAMESPACE}">`,
  "<fx:DocumentType>INVOICE</fx:DocumentType>",
  `<fx:DocumentFileName>${FACTUR_X_FILENAME}</fx:DocumentFileName>`,
  "<fx:Version>1.0</fx:Version>",
  "<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>",
  "</rdf:Description>",
].join("");

/** Adds extension schema and Factur-X metadata to the invoice PDF's XMP */
function withFacturX(xmp: string): string {
  const bag = "<pdfaExtension:schemas><rdf:Bag>";
  if (!xmp.includes(bag) || !xmp.includes("</rdf:RDF>")) throw new Error("Invoice PDF XMP lacks PDF/A extension schemas");
  return xmp.replace(bag, `${bag}${FX_SCHEMA}`).replace("</rdf:RDF>", `${FX_DESCRIPTION}</rdf:RDF>`);
}

/**
 * Embeds CII XML into a PDF/A-3b whose XMP already contains extension schemas (`<pdfaExtension:schemas><rdf:Bag>`),
 * such as PDFs from Typst. `date` is the invoice date: like Typst, it sets the attachment timestamps so the same
 * invoice always yields the exact same PDF.
 */
export async function embedFacturX(visual: Uint8Array, xml: string, date: string): Promise<Uint8Array> {
  // updateMetadata: false, otherwise pdf-lib sets Producer and dates in Info differently from XMP
  const pdf = await PDFDocument.load(visual, { updateMetadata: false });
  if (pdf.getTitle()) pdf.catalog.getOrCreateViewerPreferences().setDisplayDocTitle(true);
  const metadata = pdf.catalog.lookup(PDFName.of("Metadata"));
  if (!(metadata instanceof PDFRawStream)) throw new Error("Invoice PDF has no XMP metadata");
  const xmp = withFacturX(new TextDecoder().decode(decodePDFRawStream(metadata).decode()));
  const bytes = new TextEncoder().encode(xmp);
  pdf.catalog.set(PDFName.of("Metadata"), pdf.context.register(pdf.context.stream(bytes, { Type: "Metadata", Subtype: "XML" })));

  const timestamp = new Date(`${date}T12:00:00Z`);
  await pdf.attach(new TextEncoder().encode(xml), FACTUR_X_FILENAME, {
    mimeType: "text/xml",
    description: "Factur-X",
    creationDate: timestamp,
    modificationDate: timestamp,
    afRelationship: AFRelationship.Alternative,
  });
  // No object streams: name tree and file specs stay plaintext for minimal readers like extractFacturXXml
  return pdf.save({ useObjectStreams: false, updateFieldAppearances: false });
}

/** The first match of `pattern` (with flag g) at or after `from` */
function findFrom(text: string, pattern: RegExp, from: number): { index: number; end: number } | undefined {
  pattern.lastIndex = from;
  const match = pattern.exec(text);
  return match ? { index: match.index, end: match.index + match[0].length } : undefined;
}

/**
 * Extracts the embedded XML file (factur-x.xml) from a ZUGFeRD PDF.
 * Intentionally minimal: expects a single text/xml attachment as written by embedFacturX.
 */
export function extractFacturXXml(pdf: Uint8Array): string | null {
  // WHATWG Encoding Standard: latin1 (windows-1252) maps each byte 0x00-0xFF to 1 UTF-16 code unit, preserving byte offsets
  const text = new TextDecoder("latin1").decode(pdf);
  // The first /Type /EmbeddedFile, then the first /Subtype /text#2Fxml after it, then the first "stream": three
  // searches in a row. One regular expression with two lazy gaps finds the same, but tries again from every later
  // /Type /EmbeddedFile and takes more than quadratic time (40 KB of them took seconds).
  const type = findFrom(text, /\/Type\s*\/EmbeddedFile\b/g, 0);
  const subtype = type && findFrom(text, /\/Subtype\s*\/text#2Fxml/g, type.end);
  const stream = subtype && findFrom(text, /stream\r?\n/g, subtype.end);
  if (!type || !stream) return null;
  const dict = text.slice(type.index, stream.end);
  // Only a direct length: (?!\d) keeps the regex from backtracking to a shorter number in "/Length 12 0 R"
  const length = /\/Length\s+(\d+)(?!\d|\s+\d+\s+R)/.exec(dict);
  const start = stream.end;
  const end = length ? start + Number(length[1]) : endBeforeEndstream(text, start);
  if (end === undefined) return null;
  const body = pdf.subarray(start, end);
  if (!/\/Filter\s*\/FlateDecode/.test(dict)) return new TextDecoder("utf-8").decode(body);
  const context = PDFContext.create();
  const streamDict = PDFDict.fromMapWithContext(new Map([[PDFName.of("Filter"), PDFName.of("FlateDecode")]]), context);
  const data = decodePdfStreamCapped(PDFRawStream.of(streamDict, body), MAX_EMBEDDED_BYTES);
  return data ? new TextDecoder("utf-8").decode(data) : null;
}

/**
 * End of the stream data without a direct length: in front of "endstream" and the one end-of-line marker before it,
 * which is not part of the data (ISO 32000-1, 7.3.8.1); undefined without "endstream"
 */
function endBeforeEndstream(text: string, start: number): number | undefined {
  const stop = text.indexOf("endstream", start);
  if (stop < 0) return undefined;
  return start + text.slice(start, stop).replace(/(?:\r\n|\r|\n)$/, "").length;
}
