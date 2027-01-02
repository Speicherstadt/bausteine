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

/** "12 0 obj". (?<!\d) instead of \b: pdfattach (poppler) writes "%%EOF5 0 obj"; without either, long digit runs take quadratic time */
const OBJECT_START = /(?<!\d)\d+\s+\d+\s+obj\b/;

/**
 * Extracts the embedded XML file (factur-x.xml) from a ZUGFeRD PDF.
 * Intentionally minimal: reads plaintext objects as written by embedFacturX and takes the first text/xml attachment.
 */
export function extractFacturXXml(pdf: Uint8Array): string | null {
  // WHATWG Encoding Standard: latin1 (windows-1252) maps each byte 0x00-0xFF to 1 UTF-16 code unit, preserving byte offsets
  const text = new TextDecoder("latin1").decode(pdf);
  // One pass over the "stream" keywords (\b: not "endstream"), so the time stays linear in the size of the PDF
  let from = 0;
  for (const keyword of text.matchAll(/\bstream\r?\n/g)) {
    // Inside the data of the stream before, such as an attached PDF
    if (keyword.index < from) continue;
    // Only this object's dictionary: what stands behind the last "12 0 obj"
    const dict = text.slice(from, keyword.index).split(OBJECT_START).at(-1) ?? "";
    const start = keyword.index + keyword[0].length;
    if (/\/Type\s*\/EmbeddedFile\b/.test(dict) && /\/Subtype\s*\/text#2Fxml/.test(dict)) {
      const end = streamEnd(text, dict, start);
      return end === undefined ? null : decodeAttachment(pdf.subarray(start, end), dict);
    }
    // Skip the data of any other stream, but only if its direct length is right: "endstream" follows
    const end = start + (directLength(dict) ?? 0);
    from = /^(?:\r\n|\r|\n)?endstream/.test(text.slice(end, end + 11)) ? end : start;
  }
  return null;
}

function directLength(dict: string): number | undefined {
  // (?!\d) keeps the regex from backtracking to a shorter number in "/Length 12 0 R"
  const length = /\/Length\s+(\d+)(?!\d|\s+\d+\s+R)/.exec(dict);
  return length ? Number(length[1]) : undefined;
}

function decodeAttachment(body: Uint8Array, dict: string): string | null {
  if (!/\/Filter\s*\/FlateDecode/.test(dict)) return new TextDecoder("utf-8").decode(body);
  const context = PDFContext.create();
  const streamDict = PDFDict.fromMapWithContext(new Map([[PDFName.of("Filter"), PDFName.of("FlateDecode")]]), context);
  const data = decodePdfStreamCapped(PDFRawStream.of(streamDict, body), MAX_EMBEDDED_BYTES);
  return data ? new TextDecoder("utf-8").decode(data) : null;
}

/**
 * End of the stream data: the direct length, otherwise in front of "endstream" and the one end-of-line marker before it,
 * which is not part of the data (ISO 32000-1, 7.3.8.1); undefined if the object ends without "endstream"
 */
function streamEnd(text: string, dict: string, start: number): number | undefined {
  const length = directLength(dict);
  if (length !== undefined) return start + length;
  const rest = text.slice(start);
  const stop = rest.indexOf("endstream");
  const data = rest.slice(0, stop);
  // If another object starts first, this "endstream" belongs to that one
  if (stop < 0 || OBJECT_START.test(data)) return undefined;
  return start + data.replace(/(?:\r\n|\r|\n)$/, "").length;
}
