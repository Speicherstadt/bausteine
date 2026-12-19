import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFString, type PDFContext, type PDFObject } from "pdf-lib";
import { EInvoiceParseError } from "./read-tree.ts";

// Well-known invoice XML filenames in hybrid PDFs, preferred in this order
const KNOWN_NAMES = ["factur-x.xml", "zugferd-invoice.xml", "xrechnung.xml"];

interface Attachment {
  filename: string;
  spec: PDFDict;
}

/**
 * Finds the embedded invoice XML in a PDF (ZUGFeRD 1/2, Factur-X, XRechnung attachment).
 * Returns null if the PDF has no XML attachment or cannot be read; skips an attachment that no XML parser reads as a
 * document (mayBeXml); throws EInvoiceParseError if decodeXmlBytes refuses the first one that may be XML, so that
 * einvoice does not read a later attachment where another XML parser reads the same bytes.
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
    if (bytes && mayBeXml(bytes)) return { filename: attachment.filename, xml: decodeXmlBytes(bytes) };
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

/** Byte order marks and the encoding each one fixes (XML 1.0, 5th edition, Appendix F.1) */
const BYTE_ORDER_MARKS = [
  { mark: [0xef, 0xbb, 0xbf], encoding: "utf-8" },
  { mark: [0xfe, 0xff], encoding: "utf-16be" },
  { mark: [0xff, 0xfe], encoding: "utf-16le" },
];

/** How far to look for the end of the XML declaration; it holds version, encoding and standalone, nothing more */
const DECLARATION_BYTES = 1024;

/** "<?xm" in EBCDIC, by which XML parsers recognise it (XML 1.0, Appendix F.1) */
const EBCDIC_START = [0x4c, 0x6f, 0xa7, 0x94];

/**
 * Decodes XML in the encoding its byte order mark or XML declaration names: UTF-8 by default, UTF-16 only with a byte
 * order mark, otherwise one of ENCODINGS. Throws EInvoiceParseError for any other encoding, for a declaration of UTF-16
 * without byte order mark, for a declaration that contradicts the byte order mark (XML 1.0, §4.3.3: fatal errors, and a
 * byte order mark a MUST for UTF-16), for bytes that are not valid in the encoding, for a declaration that does not end
 * within the first KB, for a second byte order mark, and for bytes that start like UCS-4, UTF-16 without byte order mark
 * or EBCDIC. Whatever einvoice reads otherwise, another XML parser could read differently: in UTF-7 it saw a DOCTYPE
 * where einvoice saw the text of a processing instruction, and a PDF attachment in UCS-4 looked like no XML to einvoice,
 * which read the next one.
 */
export function decodeXmlBytes(bytes: Uint8Array): string {
  const bom = BYTE_ORDER_MARKS.find(({ mark }) => startsWith(bytes, mark));
  refuseDetectedEncoding(bytes, bom);
  const declared = declaredEncoding(
    new TextDecoder((bom?.encoding ?? "latin1") as ConstructorParameters<typeof TextDecoder>[0]).decode(bytes.subarray(0, DECLARATION_BYTES)),
  );
  if (bom) {
    if (declared && !fitsByteOrderMark(declared, bom.encoding)) {
      throw new EInvoiceParseError(`XML encoding ${declared} contradicts the byte order mark (${bom.encoding})`);
    }
    const text = decode(decoderFor(bom.encoding), bytes);
    if (text.startsWith("\uFEFF")) throw new EInvoiceParseError("XML starts with a second byte order mark");
    return text;
  }
  const decoder = decoderFor(declared ?? "utf-8");
  if (decoder.encoding.startsWith("utf-16")) throw new EInvoiceParseError("XML in UTF-16 needs a byte order mark");
  return decode(decoder, bytes);
}

const startsWith = (bytes: Uint8Array, prefix: number[]) => prefix.every((byte, i) => bytes[i] === byte);

/** Byte order marks of UCS-4 in the four byte orders (XML 1.0, Appendix F.1) */
const UCS4_MARKS = [
  [0x00, 0x00, 0xfe, 0xff],
  [0xff, 0xfe, 0x00, 0x00],
  [0x00, 0x00, 0xff, 0xfe],
  [0xfe, 0xff, 0x00, 0x00],
];

interface Unit {
  size: number;
  at: number;
  /** UCS-4 only: the most and second most significant byte of a unit */
  high?: [number, number];
}

/** How an ASCII character is laid out: in units of `size` bytes, at byte `at`, the other bytes zero */
const UTF8: Unit = { size: 1, at: 0 };
const UTF16: Record<string, Unit> = { "utf-16be": { size: 2, at: 1 }, "utf-16le": { size: 2, at: 0 } };
/** UCS-4 in the orders 1234, 4321, 2143 and 3412 */
const UCS4: Unit[] = [
  { size: 4, at: 3, high: [0, 1] },
  { size: 4, at: 0, high: [3, 2] },
  { size: 4, at: 2, high: [1, 0] },
  { size: 4, at: 1, high: [2, 3] },
];
const DETECTED: Unit[] = [UTF8, ...Object.values(UTF16), ...UCS4];

const XML_SPACE = new Set([0x20, 0x09, 0x0d, 0x0a]);

/**
 * Whether an XML parser could read the bytes as a document: behind a byte order mark in its encoding, otherwise in
 * UTF-8 or any encoding parsers detect from the first bytes (XML 1.0, Appendix F.1; expat takes a NUL as first or
 * second byte for UTF-16), they start with white space and "<" (§2.8). Bytes that start like UCS-4, EBCDIC or with a
 * second byte order mark count too, so that decodeXmlBytes refuses them. Anything else, such as an attached
 * spreadsheet, is no XML for any of them.
 */
export function mayBeXml(bytes: Uint8Array): boolean {
  if (startsWith(bytes, EBCDIC_START) || UCS4_MARKS.some((mark) => startsWith(bytes, mark))) return true;
  const bom = BYTE_ORDER_MARKS.find(({ mark }) => startsWith(bytes, mark));
  const rest = bytes.subarray(bom?.mark.length ?? 0);
  if (bom && startsWith(rest, bom.mark)) return true;
  const units = bom ? [UTF16[bom.encoding] ?? UTF8] : DETECTED;
  return units.some((unit) => startsWithTag(rest, unit));
}

function startsWithTag(bytes: Uint8Array, { size, at, high }: Unit): boolean {
  for (let unit = 0; unit + size <= bytes.length; unit += size) {
    for (let i = 0; i < size; i++) if (i !== at && bytes[unit + i] !== 0) return false;
    const char = bytes[unit + at] ?? 0;
    if (char === 0x3c) return !high || isCharacter(bytes.subarray(unit + size, unit + 2 * size), high);
    if (!XML_SPACE.has(char)) return false;
  }
  return false;
}

/**
 * Whether the UCS-4 unit behind "<" is a character, at most U+10FFFF (§2.2). A video or HEIC photo whose first box is
 * 60 bytes long starts with 00 00 00 3C and its type ("ftyp") behind; no parser reads that as a document.
 */
function isCharacter(unit: Uint8Array, [first, second]: [number, number]): boolean {
  return (unit[first] ?? 0) === 0 && (unit[second] ?? 0) <= 0x10;
}

/**
 * Refuses the starts by which XML parsers detect an encoding without reading a declaration (XML 1.0, Appendix F.1):
 * UCS-4 with or without byte order mark, UTF-16 without one, EBCDIC. A NUL among the first bytes is no XML character in
 * UTF-8 (§2.2), so it can only mean one of the first two.
 */
function refuseDetectedEncoding(bytes: Uint8Array, bom: (typeof BYTE_ORDER_MARKS)[number] | undefined): void {
  const start = bytes.subarray(bom?.mark.length ?? 0).subarray(0, 4);
  const wide = bom?.encoding.startsWith("utf-16") ? start[0] === 0 && start[1] === 0 : start.includes(0);
  if (wide) throw new EInvoiceParseError("XML in UCS-4 or in UTF-16 without byte order mark is not supported");
  if (!bom && startsWith(bytes, EBCDIC_START)) throw new EInvoiceParseError("Unsupported XML encoding EBCDIC");
}

/** The encoding the XML declaration at the start names (XML 1.0, productions [23], [80], [81]), if there is one */
function declaredEncoding(head: string): string | undefined {
  const start = /^\s*<\?xml[\s?]/.exec(head);
  if (!start) return undefined;
  const end = head.indexOf("?>", start[0].length - 1);
  if (end < 0) throw new EInvoiceParseError(`XML declaration does not end within the first ${DECLARATION_BYTES} bytes`);
  return /\sencoding\s*=\s*(["'])([A-Za-z][\w.-]*)\1/.exec(head.slice(0, end))?.[2];
}

/**
 * Encodings einvoice reads, as TextDecoder names them: UTF-8, which XRechnung (3.0.2, section 6.1) and Peppol (rule XML-1)
 * require, UTF-16 and Latin-1 as windows-1252 (TextDecoder reads ISO-8859-1 and US-ASCII so) or ISO-8859-15. Multibyte
 * encodings such as ISO-2022-JP, Big5 or GB2312 are left out: TextDecoder and libxml2 split the same bytes differently
 * there, so a comment or CDATA section ended for only one of them.
 */
const ENCODINGS = new Set(["utf-8", "utf-16le", "utf-16be", "windows-1252", "iso-8859-15"]);

/** A strict decoder for an encoding in ENCODINGS, by any of its labels */
function decoderFor(label: string): TextDecoder {
  const decoder = knownDecoder(label);
  if (!decoder || !ENCODINGS.has(decoder.encoding)) throw new EInvoiceParseError(`Unsupported XML encoding ${label}`);
  return decoder;
}

function knownDecoder(label: string): TextDecoder | undefined {
  try {
    return new TextDecoder(label as ConstructorParameters<typeof TextDecoder>[0], { fatal: true });
  } catch {
    return undefined;
  }
}

/** Invalid bytes throw: TextDecoder would read U+FFFD where other XML parsers stop or read something else */
function decode(decoder: TextDecoder, bytes: Uint8Array): string {
  try {
    return decoder.decode(bytes);
  } catch {
    throw new EInvoiceParseError(`XML is not valid ${decoder.encoding}`);
  }
}

/**
 * Whether a declared encoding is the one the byte order mark fixes. Behind a UTF-16 mark only "UTF-16", which leaves the
 * byte order to the mark (XML 1.0, Appendix F.1), and the name of that order count: TextDecoder reads aliases such as
 * "UCS-2" or "unicode" as UTF-16LE, libxml2 reads some of them in the other order.
 */
function fitsByteOrderMark(label: string, bom: string): boolean {
  const name = label.toLowerCase();
  if (bom.startsWith("utf-16")) return name === "utf-16" || name === bom;
  return decoderFor(label).encoding === bom;
}
