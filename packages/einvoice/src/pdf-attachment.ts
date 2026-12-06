import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, type PDFContext, type PDFObject } from "pdf-lib";

// Well-known invoice XML filenames in hybrid PDFs, preferred in this order
const KNOWN_NAMES = ["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"];

interface Attachment {
  filename: string;
  spec: PDFDict;
}

/**
 * Finds the embedded invoice XML in a PDF (ZUGFeRD 1/2, Factur-X, XRechnung attachment).
 * Returns null if the PDF has no XML attachment or cannot be read.
 */
export async function extractEmbeddedXml(pdf: Uint8Array): Promise<{ filename: string; xml: string } | null> {
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  } catch {
    return null;
  }
  const attachments = collectAttachments(doc);
  const ranked = new Set([
    ...KNOWN_NAMES.flatMap((name) => attachments.filter((a) => a.filename.toLowerCase() === name)),
    ...attachments.filter((a) => a.filename.toLowerCase().endsWith(".xml") || isXmlSubtype(a.spec, doc.context)),
  ]);
  // Inflate each stream at most once and cap total attempts: otherwise many file specs pointing at the same
  // deflate bomb would keep the process busy indefinitely
  const tried = new Set<PDFRawStream>();
  for (const attachment of ranked) {
    const stream = embeddedFile(attachment.spec, doc.context);
    if (!stream || tried.has(stream)) continue;
    if (tried.size >= MAX_EMBEDDED_ATTEMPTS) break;
    tried.add(stream);
    const bytes = await embeddedBytes(stream, doc.context);
    if (!bytes) continue;
    const xml = decodeXmlBytes(bytes);
    if (xml.trimStart().startsWith("<")) return { filename: attachment.filename, xml };
  }
  return null;
}

function collectAttachments(doc: PDFDocument): Attachment[] {
  const { context, catalog } = doc;
  const specs = new Set<PDFDict>();
  const add = (obj: PDFObject | undefined) => {
    const spec = obj && context.lookup(obj);
    if (spec instanceof PDFDict) specs.add(spec);
  };

  // 1. Name tree /Names /EmbeddedFiles (including /Kids)
  const names = catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  const tree = names?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  const seen = new Set<PDFDict>();
  const walk = (node: PDFDict | undefined) => {
    if (!node || seen.has(node)) return;
    seen.add(node);
    const pairs = node.lookupMaybe(PDFName.of("Names"), PDFArray);
    if (pairs) for (let i = 1; i < pairs.size(); i += 2) add(pairs.get(i));
    const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) walk(kids.lookupMaybe(i, PDFDict));
  };
  walk(tree);

  // 2. Catalog /AF (PDF/A-3)
  const af = catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  if (af) for (let i = 0; i < af.size(); i++) add(af.get(i));

  // 3. Fallback: any file specification dictionary with an embedded file
  if (specs.size === 0) {
    for (const [, obj] of context.enumerateIndirectObjects()) {
      if (obj instanceof PDFDict && obj.has(PDFName.of("EF"))) add(obj);
    }
  }

  return [...specs].map((spec) => ({ spec, filename: specName(spec) }));
}

function specName(spec: PDFDict): string {
  for (const key of ["UF", "F"]) {
    const value = spec.lookup(PDFName.of(key));
    if (value instanceof PDFString || value instanceof PDFHexString) return value.decodeText().trim();
  }
  return "";
}

function embeddedFile(spec: PDFDict, context: PDFContext): PDFRawStream | undefined {
  const ef = spec.lookupMaybe(PDFName.of("EF"), PDFDict);
  for (const key of ["F", "UF"]) {
    const ref = ef?.get(PDFName.of(key));
    const stream = ref && context.lookup(ref);
    if (stream instanceof PDFRawStream) return stream;
  }
  return undefined;
}

function isXmlSubtype(spec: PDFDict, context: PDFContext): boolean {
  const subtype = embeddedFile(spec, context)?.dict.lookup(PDFName.of("Subtype"));
  return subtype instanceof PDFName && /xml/i.test(subtype.decodeText());
}

/** Upper bound for an inflated attachment: a small upload must not expand into gigabytes (deflate bomb) */
export const MAX_EMBEDDED_BYTES = 32 * 1024 * 1024;
/** Maximum number of distinct attachments inflated before giving up */
export const MAX_EMBEDDED_ATTEMPTS = 8;

function concatChunks(chunks: Uint8Array[], total: number): Uint8Array {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/** Reads a pdf-lib stream in 64 KiB chunks, aborting once the output exceeds `limit` bytes */
export function decodePdfStreamCapped(stream: PDFRawStream, limit: number): Uint8Array | null {
  try {
    const decoded = decodePDFRawStream(stream);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (let chunk = decoded.getBytes(65_536); chunk.length > 0; chunk = decoded.getBytes(65_536)) {
      total += chunk.length;
      if (total > limit) return null;
      chunks.push(chunk as Uint8Array);
    }
    return concatChunks(chunks, total);
  } catch {
    return null;
  }
}

type InflateOutcome = { ok: true; bytes: Uint8Array } | { ok: false; reason: "limit" | "trailing" | "corrupt" };

/**
 * Inflates a zlib/FlateDecode stream (ISO 32000-1 §7.4.4, RFC 1950) using WICG Compression Streams
 * (`DecompressionStream("deflate")`, native in browsers, Bun, and Node) with a hard byte cap against deflate bombs.
 */
async function inflateCapped(compressed: Uint8Array, limit: number): Promise<InflateOutcome> {
  const stream = new DecompressionStream("deflate");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const writing = writer
    .write(new Uint8Array(compressed))
    .then(() => writer.close())
    .catch(() => {});
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "limit" };
      }
      chunks.push(value);
    }
    return { ok: true, bytes: concatChunks(chunks, total) };
  } catch (error) {
    await reader.cancel().catch(() => {});
    const message = error instanceof Error ? error.message : "";
    // WICG Compression Streams rejects trailing bytes after Z_STREAM_END (e.g. \r\n before endstream in PDFs)
    return { ok: false, reason: /trailing|extra bytes/i.test(message) ? "trailing" : "corrupt" };
  } finally {
    await writing;
  }
}

async function embeddedBytes(stream: PDFRawStream, context: PDFContext): Promise<Uint8Array | null> {
  const filter = stream.dict.lookup(PDFName.of("Filter"));
  const filters = filter instanceof PDFArray ? filter.asArray().map((f) => context.lookup(f)) : filter ? [filter] : [];
  if (filters.length === 0) return stream.contents;
  if (filters.length > 1 || filters[0] !== PDFName.of("FlateDecode")) {
    // Rare filters (LZW, ASCII85 …): read in chunks and abort at the limit
    const decoded = decodePdfStreamCapped(stream, MAX_EMBEDDED_BYTES);
    if (decoded) return decoded;
  }
  // Flate via Web DecompressionStream with output cap; predictors do not occur on XML attachments
  const inflated = await inflateCapped(stream.contents, MAX_EMBEDDED_BYTES);
  if (inflated.ok) return inflated.bytes;
  // Real-world PDFs sometimes leave trailing bytes (e.g. \r\n) before endstream; pdf-lib stops cleanly at Z_STREAM_END
  if (inflated.reason === "trailing") return decodePdfStreamCapped(stream, MAX_EMBEDDED_BYTES);
  return null;
}

/** Decodes UTF-8 (with or without BOM), UTF-16 with BOM, or declared encoding such as ISO-8859-1 */
export function decodeXmlBytes(bytes: Uint8Array): string {
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, 200));
  const encoding = /^\s*<\?xml[^>]*encoding\s*=\s*["']([\w.-]+)["']/i.exec(head)?.[1]?.toLowerCase();
  if (encoding && encoding !== "utf-8" && encoding !== "utf8") {
    try {
      return new TextDecoder(encoding as ConstructorParameters<typeof TextDecoder>[0]).decode(bytes);
    } catch {
      // Unknown encoding: fall back to UTF-8
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}
