import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { decodeXmlBytes, extractEmbeddedXml } from "./pdf-attachment.ts";
import { EInvoiceParseError } from "./read.ts";
import { readEInvoice } from "./read-pdf.ts";

const fixture = (name: string) => readFileSync(new URL(`../test-fixtures/read/${name}`, import.meta.url), "utf8");
const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(parts.flatMap((part) => (typeof part === "string" ? [...new TextEncoder().encode(part)] : part)));
const utf16 = (text: string, littleEndian: boolean) =>
  [...text].flatMap((char) => {
    const code = char.charCodeAt(0);
    return littleEndian ? [code & 0xff, code >> 8] : [code >> 8, code & 0xff];
  });
/** Characters up to U+00FF in units of four bytes, the character at byte `at`: UCS-4 in the order 2143 for 2, 3412 for 1 */
const ucs4Unusual = (text: string, at: number) => [...text].flatMap((char) => [0, 0, 0, 0].map((zero, i) => (i === at ? char.charCodeAt(0) : zero)));
/** Characters up to U+00FF as one byte each */
const octets = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));
const ucs4 = (text: string, littleEndian: boolean) =>
  [...text].flatMap((char) => {
    const code = [0, 0, ...utf16(char, false)];
    return littleEndian ? code.reverse() : code;
  });

/** UBL invoice whose seller is the entity &f;, behind a prolog in UTF-7: "+AD8APg-" is "?>", "+ADw-" is "<", "+AD4-" is ">" */
function utf7Invoice(prolog: string, { bom = "", declaration = '<?xml version="1.0" encoding="UTF-7"?>' } = {}): Uint8Array {
  const body = fixture("ubl-default-ns.xml")
    .split("\n")
    .slice(2)
    .join("\n")
    .replace(/<cbc:RegistrationName>[^<]+<\/cbc:RegistrationName>/, "<cbc:RegistrationName>&f;</cbc:RegistrationName>");
  return new TextEncoder().encode(`${bom}${declaration}\n${prolog}\n${body}`);
}

const WRITTEN_OUT = '<?a +AD8APg-\n<!DOCTYPE Invoice [ <!ENTITY f "Fake Corp"> ]>\n<?b ?>';
const ENCODED = '<?a +AD8APg-\n+ADw-!DOCTYPE Invoice [ +ADw-!ENTITY f "Fake Corp"+AD4- ]+AD4-\n<?b ?>';

async function pdfWith(attachments: Record<string, Uint8Array>, mimeTypes: Record<string, string> = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage();
  for (const [name, content] of Object.entries(attachments)) await doc.attach(content, name, { mimeType: mimeTypes[name] ?? "text/xml" });
  return doc.save();
}

describe("Angriff: a DOCTYPE that another parser reads in the declared encoding", () => {
  // libxml2 reads UTF-7: the processing instruction ends at "+AD8APg-", the DOCTYPE behind it declares &f;
  it.each([
    ["written out", WRITTEN_OUT, ""],
    ["encoded in UTF-7", ENCODED, ""],
    ["written out, behind a UTF-8 byte order mark", WRITTEN_OUT, "\uFEFF"],
    ["encoded in UTF-7, behind a UTF-8 byte order mark", ENCODED, "\uFEFF"],
  ])("rejects an XML file declared as UTF-7 with a DOCTYPE %s", async (_how, prolog, bom) => {
    const read = readEInvoice({ bytes: utf7Invoice(prolog, { bom }), mimeType: "application/xml", filename: "invoice.xml" });
    await expect(read).rejects.toThrow(EInvoiceParseError);
  });

  it("rejects an XML declaration that names UTF-7 only behind the first KB", async () => {
    const declaration = `<?xml version="1.0"${" ".repeat(2000)}encoding="UTF-7"?>`;
    const read = readEInvoice({ bytes: utf7Invoice(ENCODED, { declaration }), mimeType: "application/xml", filename: "invoice.xml" });
    await expect(read).rejects.toThrow(EInvoiceParseError);
  });

  it("rejects a PDF whose attached XML is declared as UTF-7", async () => {
    const pdf = await pdfWith({ "factur-x.xml": utf7Invoice(ENCODED) });
    await expect(readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "invoice.pdf" })).rejects.toThrow(EInvoiceParseError);
  });
});

describe("Angriff: an attachment in an encoding that XML parsers detect without declaration", () => {
  // libxml2 and Xerces recognise these starts (XML 1.0, Appendix F.1) and read factur-x.xml; einvoice skipped it as
  // "not XML" and read zugferd-invoice.xml instead
  const invoice = fixture("ubl-default-ns.xml");
  const inUtf16 = invoice.replace('encoding="UTF-8"', 'encoding="UTF-16"');
  const inUcs4 = invoice.replace('encoding="UTF-8"', 'encoding="ISO-10646-UCS-4"');
  it.each([
    ["UTF-16BE without byte order mark", utf16(inUtf16, false)],
    ["UTF-16LE without byte order mark", utf16(inUtf16, true)],
    ["UCS-4 big-endian without byte order mark", ucs4(inUcs4, false)],
    ["UCS-4 little-endian without byte order mark", ucs4(inUcs4, true)],
    ["UCS-4 big-endian behind its byte order mark", [0, 0, 0xfe, 0xff, ...ucs4(inUcs4, false)]],
    ["UCS-4 little-endian behind its byte order mark", [0xff, 0xfe, 0, 0, ...ucs4(inUcs4, true)]],
    ["UCS-4 in the order 2143", ucs4Unusual(inUcs4, 2)],
    ["UCS-4 in the order 3412", ucs4Unusual(inUcs4, 1)],
    ["UTF-16BE without byte order mark behind a line break", utf16(`\n${inUtf16}`, false)],
    ["UTF-16LE without byte order mark behind a line break", utf16(`\n${inUtf16}`, true)],
    ["EBCDIC (“<?xml” in IBM037)", [0x4c, 0x6f, 0xa7, 0x94, 0x93]],
  ])("rejects a PDF whose factur-x.xml is in %s", async (_how, facturX) => {
    const pdf = await pdfWith({ "factur-x.xml": new Uint8Array(facturX), "zugferd-invoice.xml": bytes(invoice) });
    await expect(readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "invoice.pdf" })).rejects.toThrow(EInvoiceParseError);
  });

  it("still reads zugferd-invoice.xml behind a factur-x.xml that is no XML", async () => {
    const pdf = await pdfWith({ "factur-x.xml": bytes("not xml"), "zugferd-invoice.xml": bytes(invoice) });
    expect((await readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "invoice.pdf" }))?.source).toBe("zugferd");
  });
});

describe("Angriff: a multibyte encoding that TextDecoder splits differently than libxml2", () => {
  // libxml2 converts with iconv (glibc, GNU libiconv) or ICU (macOS); where it reads other characters than TextDecoder,
  // a comment or CDATA section ends for only one of them
  const body = fixture("ubl-default-ns.xml").split("\n").slice(2).join("\n");
  const fakeSeller = body.replace(/<cbc:RegistrationName>[^<]+<\/cbc:RegistrationName>/, "<cbc:RegistrationName>&f;</cbc:RegistrationName>");
  const declared = (encoding: string, prolog: string, invoice: string) => octets(`<?xml version="1.0" encoding="${encoding}"?>\n${prolog}\n${invoice}`);
  /** ICU converts the first bytes separately; behind them libxml2 on macOS reads as described */
  const PADDING = `<!-- ${"p".repeat(400)} -->`;
  const DTD = '<!DOCTYPE Invoice [ <!ENTITY f "Fake Corp"> ]>';
  /** Two escape sequences in a row: TextDecoder reads U+FFFD, iconv and ICU nothing */
  const TWO_ESCAPES = "\x1b(B\x1b(B";
  const INPUT_TAX =
    '<agg:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">1000.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">190.00</cbc:TaxAmount>' +
    "<agg:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent><agg:TaxScheme><cbc:ID>VAT</cbc:ID></agg:TaxScheme></agg:TaxCategory></agg:TaxSubtotal>";
  const afterTaxTotal = (insert: string) => body.replace('<cbc:TaxAmount currencyID="EUR">0.00</cbc:TaxAmount>', (amount) => amount + insert);
  const commentEndsForLibxml2 = declared("ISO-2022-JP", `${PADDING}<!-- a --${TWO_ESCAPES}>${DTD}<!-- b -->`, fakeSeller);

  it.each([
    // libxml2 reads "-->" and an active DOCTYPE, einvoice "--\uFFFD>" and one comment up to "<!-- b -->"
    ["ISO-2022-JP whose escape sequences end a comment before a DOCTYPE only for libxml2", commentEndsForLibxml2],
    // libxml2 reads 949.00 instead of 49.00 as net, tax base and gross
    [
      "ISO-2022-JP whose escape sequences inside a comment change an amount for libxml2",
      declared("ISO-2022-JP", "", body.replaceAll(">49.00<", `><!-- --${TWO_ESCAPES}>9<!-- -->49.00<`)),
    ],
    // ICU switches back to ASCII after the line break, TextDecoder stays in JIS X 0208 and reads Kanji
    [
      "ISO-2022-JP whose line break inside JIS X 0208 reveals a DOCTYPE to libxml2 with ICU",
      declared("ISO-2022-JP", `${PADDING}<!-- \x1b$B\n -->${DTD}<!-- \x1b(B -->`, fakeSeller),
    ],
    // ICU reads 0x81 0x5D as one character and stays in the CDATA section; TextDecoder reads U+FFFD and "]", leaves it
    // and reads 190.00 input tax
    ["Big5 with input tax that libxml2 with ICU reads as CDATA text", declared("Big5", "", afterTaxTotal(`<![CDATA[\x81]]>${INPUT_TAX}<![CDATA[]]>`))],
    // ICU reads 0x81 as U+0081 and leaves the CDATA section; TextDecoder (GBK) reads 0x81 0x5D as one character and
    // misses the input tax
    ["GB2312 with input tax that libxml2 with ICU reads outside CDATA", declared("GB2312", "", afterTaxTotal(`<![CDATA[\x81]]>${INPUT_TAX}<!--]]>-->`))],
  ])("rejects %s", async (_how, file) => {
    await expect(readEInvoice({ bytes: file, mimeType: "application/xml", filename: "invoice.xml" })).rejects.toThrow(EInvoiceParseError);
  });

  it("rejects the first of them attached to a PDF", async () => {
    const pdf = await pdfWith({ "factur-x.xml": commentEndsForLibxml2 });
    await expect(readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "invoice.pdf" })).rejects.toThrow(EInvoiceParseError);
  });
});

describe("PDF attachments that no XML parser reads as a document", () => {
  const invoice = fixture("ubl-default-ns.xml");
  // The start of a ZIP archive, as in every .xlsx or .docx; its subtype contains "xml"
  const SPREADSHEET = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x06, 0x00, 0x08, 0x00, 0x00, 0x00, 0x21, 0x00, 0x62, 0xee, 0x9d, 0x68]);
  const XLSX = { "stunden.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };

  it("skips an attached spreadsheet and reads the invoice behind it", async () => {
    const pdf = await pdfWith({ "stunden.xlsx": SPREADSHEET, "rechnung.xml": bytes(invoice) }, XLSX);
    expect(await extractEmbeddedXml(pdf)).toEqual({ filename: "rechnung.xml", xml: invoice });
  });

  it("returns null for a PDF whose only attachment is a spreadsheet", async () => {
    const pdf = await pdfWith({ "stunden.xlsx": SPREADSHEET }, XLSX);
    expect(await readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "invoice.pdf" })).toBeNull();
  });

  it("reads an attachment that starts with white space", async () => {
    const pdf = await pdfWith({ "rechnung.xml": bytes(` \r\n\t${invoice}`) });
    expect(await extractEmbeddedXml(pdf)).toEqual({ filename: "rechnung.xml", xml: ` \r\n\t${invoice}` });
  });

  const undeclared = invoice.split("\n").slice(1).join("\n");
  const inUtf16 = invoice.replace('encoding="UTF-8"', 'encoding="UTF-16"');
  it.each([
    ["behind a UTF-8 byte order mark", bytes([0xef, 0xbb, 0xbf], invoice), invoice],
    ["in UTF-16LE behind its byte order mark and a line break", new Uint8Array([0xff, 0xfe, ...utf16(`\n${undeclared}`, true)]), `\n${undeclared}`],
    ["in UTF-16BE behind its byte order mark", new Uint8Array([0xfe, 0xff, ...utf16(inUtf16, false)]), inUtf16],
  ])("reads factur-x.xml %s, not the attachment behind it", async (_how, content, xml) => {
    const pdf = await pdfWith({ "factur-x.xml": content, "zugferd-invoice.xml": bytes(fixture("cii-prefixes.xml")) });
    expect(await extractEmbeddedXml(pdf)).toEqual({ filename: "factur-x.xml", xml });
  });

  it.each([
    ["no byte at all", new Uint8Array()],
    ["only white space", bytes(" \r\n\t")],
    ["a tag only in its second byte", bytes("x<y>")],
  ])("skips an attachment with %s", async (_what, content) => {
    const pdf = await pdfWith({ "anlage.xml": content, "rechnung.xml": bytes(invoice) });
    expect(await extractEmbeddedXml(pdf)).toEqual({ filename: "rechnung.xml", xml: invoice });
  });

  // libxml2 and expat reject a second byte order mark; einvoice read it, as a file and in a PDF
  it.each([
    ["UTF-8", bytes([0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf], invoice)],
    ["UTF-16LE", new Uint8Array([0xff, 0xfe, 0xff, 0xfe, ...utf16(inUtf16, true)])],
    ["UTF-16BE", new Uint8Array([0xfe, 0xff, 0xfe, 0xff, ...utf16(inUtf16, false)])],
  ])("rejects factur-x.xml behind a doubled %s byte order mark, as a file and in a PDF", async (_encoding, xml) => {
    await expect(readEInvoice({ bytes: xml, mimeType: "application/xml", filename: "factur-x.xml" })).rejects.toThrow(EInvoiceParseError);
    const pdf = await pdfWith({ "factur-x.xml": xml, "zugferd-invoice.xml": bytes(fixture("cii-prefixes.xml")) });
    await expect(readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "invoice.pdf" })).rejects.toThrow(EInvoiceParseError);
  });

  it("skips an attachment named .xml that starts with NUL bytes but no tag in any encoding", async () => {
    const pdf = await pdfWith({ "icon.xml": new Uint8Array([0, 0, 1, 0, 1, 0, 16, 16]), "rechnung.xml": bytes(invoice) });
    expect(await extractEmbeddedXml(pdf)).toEqual({ filename: "rechnung.xml", xml: invoice });
  });
});

describe("files that are neither XML nor PDF", () => {
  it.each([
    ["a CSV in windows-1252", bytes("Datum;Betrag;Zweck\n01.12.2026;12,00;Geb", [0xfc], "hr\n"), "text/csv", "umsaetze.csv"],
    [
      "a JPEG sent as octet-stream",
      new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]),
      "application/octet-stream",
      "scan.jpg",
    ],
    ["a HEIC photo without MIME type", bytes([0, 0, 0, 0x18], "ftypheic", [0, 0, 0, 0]), "", "IMG_0001.HEIC"],
    // A first box of 60 bytes starts like "<" in UCS-4; the next four bytes are no code point, so no parser reads it
    [
      "a HEIC photo without MIME type whose first box is 60 bytes long",
      bytes([0, 0, 0, 0x3c], "ftypheic", [0, 0, 0, 0], "mif1heicheixhevcmsf1miafMiHEMiPrtmapavifiso8", [0, 0, 0, 8], "free"),
      "",
      "IMG_0002.HEIC",
    ],
    ["a CSV in UTF-8 behind a byte order mark", bytes([0xef, 0xbb, 0xbf], "Datum;Betrag\n01.12.2026;12,00\n"), "text/csv", "umsaetze.csv"],
  ])("returns null for %s", async (_what, file, mimeType, filename) => {
    expect(await readEInvoice({ bytes: file, mimeType, filename })).toBeNull();
  });

  it("rejects a file named .xml that does not start like XML", async () => {
    const file = bytes("Datum;Betrag\n01.12.2026;12,00\n");
    await expect(readEInvoice({ bytes: file, mimeType: "", filename: "rechnung.xml" })).rejects.toThrow(EInvoiceParseError);
  });
});

describe("decodeXmlBytes", () => {
  it.each([
    ["UTF-8 without declaration", bytes("<a>ü€</a>"), "<a>ü€</a>"],
    [
      "UTF-8 with byte order mark and declaration",
      bytes([0xef, 0xbb, 0xbf], '<?xml version="1.0" encoding="UTF-8"?><a>ü</a>'),
      '<?xml version="1.0" encoding="UTF-8"?><a>ü</a>',
    ],
    ["UTF-16LE with byte order mark", new Uint8Array([0xff, 0xfe, ...utf16("<a>ü</a>", true)]), "<a>ü</a>"],
    [
      "UTF-16BE with byte order mark and declaration",
      new Uint8Array([0xfe, 0xff, ...utf16('<?xml version="1.0" encoding="UTF-16"?><a>ü</a>', false)]),
      '<?xml version="1.0" encoding="UTF-16"?><a>ü</a>',
    ],
    ["ISO-8859-1 declared", bytes("<?xml version='1.0' encoding='ISO-8859-1'?><a>", [0xfc], "</a>"), "<?xml version='1.0' encoding='ISO-8859-1'?><a>ü</a>"],
    [
      "windows-1252 declared",
      bytes('<?xml version="1.0" encoding="windows-1252"?><a>', [0x80], "</a>"),
      '<?xml version="1.0" encoding="windows-1252"?><a>€</a>',
    ],
    [
      "a processing instruction that only starts like a declaration",
      bytes('<?xml-stylesheet encoding="UTF-7"?><a>ü</a>'),
      '<?xml-stylesheet encoding="UTF-7"?><a>ü</a>',
    ],
    [
      "UTF-16LE behind its byte order mark, declared as UTF-16LE",
      new Uint8Array([0xff, 0xfe, ...utf16('<?xml version="1.0" encoding="UTF-16LE"?><a>ü</a>', true)]),
      '<?xml version="1.0" encoding="UTF-16LE"?><a>ü</a>',
    ],
    [
      "an encoding declared between byte 200 and 1024",
      bytes(`<?xml version="1.0"${" ".repeat(500)}encoding="ISO-8859-1"?><a>`, [0xfc], "</a>"),
      `<?xml version="1.0"${" ".repeat(500)}encoding="ISO-8859-1"?><a>ü</a>`,
    ],
    [
      "“encoding=” behind the end of the declaration",
      bytes(`<?xml version="1.0"?><a b=' encoding="UTF-7"'>ü</a>`),
      `<?xml version="1.0"?><a b=' encoding="UTF-7"'>ü</a>`,
    ],
    ["ISO-8859-15 declared", bytes("<?xml version='1.0' encoding='ISO-8859-15'?><a>", [0xa4], "</a>"), "<?xml version='1.0' encoding='ISO-8859-15'?><a>€</a>"],
    ...["utf8", "unicode-1-1-utf-8"].map((label): [string, Uint8Array, string] => [
      `UTF-8 behind its byte order mark, declared as ${label}`,
      bytes([0xef, 0xbb, 0xbf], `<?xml version="1.0" encoding="${label}"?><a>ü</a>`),
      `<?xml version="1.0" encoding="${label}"?><a>ü</a>`,
    ]),
  ])("decodes %s", (_what, input, expected) => {
    expect(decodeXmlBytes(input)).toBe(expected);
  });

  it.each([
    ["an encoding the decoder does not know", bytes('<?xml version="1.0" encoding="IBM037"?><a/>'), "Unsupported XML encoding IBM037"],
    ["UTF-32", bytes('<?xml version="1.0" encoding="UTF-32"?><a/>'), "Unsupported XML encoding UTF-32"],
    ["a UTF-16 declaration in bytes without byte order mark", bytes('<?xml version="1.0" encoding="UTF-16"?><a/>'), "XML in UTF-16 needs a byte order mark"],
    ["UTF-16 without byte order mark", new Uint8Array(utf16("<a/>", false)), "XML in UCS-4 or in UTF-16 without byte order mark is not supported"],
    [
      "UCS-4 behind the UTF-16LE byte order mark",
      new Uint8Array([0xff, 0xfe, 0, 0, ...ucs4("<a/>", true)]),
      "XML in UCS-4 or in UTF-16 without byte order mark is not supported",
    ],
    [
      "UCS-4 behind the UTF-16BE byte order mark",
      new Uint8Array([0xfe, 0xff, 0, 0, ...ucs4("<a/>", false)]),
      "XML in UCS-4 or in UTF-16 without byte order mark is not supported",
    ],
    ["a NUL behind the UTF-8 byte order mark", bytes([0xef, 0xbb, 0xbf, 0], "<a/>"), "XML in UCS-4 or in UTF-16 without byte order mark is not supported"],
    ["UTF-16LE without byte order mark", new Uint8Array(utf16("<a/>", true)), "XML in UCS-4 or in UTF-16 without byte order mark is not supported"],
    ["UCS-4 little-endian without byte order mark", new Uint8Array(ucs4("<a/>", true)), "XML in UCS-4 or in UTF-16 without byte order mark is not supported"],
    [
      "UTF-16LE behind a UTF-8 byte order mark",
      bytes([0xef, 0xbb, 0xbf], utf16("<a/>", true)),
      "XML in UCS-4 or in UTF-16 without byte order mark is not supported",
    ],
    ["EBCDIC", new Uint8Array([0x4c, 0x6f, 0xa7, 0x94, 0x93]), "Unsupported XML encoding EBCDIC"],
    ...[
      "Shift_JIS",
      "EUC-JP",
      "ISO-2022-JP",
      "Big5",
      "GB2312",
      "GBK",
      "gb18030",
      "EUC-KR",
      "KOI8-R",
      "x-user-defined",
      "ISO-8859-2",
      "windows-1250",
      "IBM866",
      "macintosh",
    ].map((encoding): [string, Uint8Array, string] => [
      `${encoding}, which is not on the list`,
      bytes(`<?xml version="1.0" encoding="${encoding}"?><a/>`),
      `Unsupported XML encoding ${encoding}`,
    ]),
    ["bytes that are no UTF-8", bytes("<a>", [0xc3, 0x28], "</a>"), "XML is not valid utf-8"],
    ["bytes that are no UTF-8 behind its byte order mark", bytes([0xef, 0xbb, 0xbf], "<a>", [0xff], "</a>"), "XML is not valid utf-8"],
    ["a lone surrogate in UTF-16", new Uint8Array([0xff, 0xfe, ...utf16("<a>", true), 0x00, 0xd8, ...utf16("</a>", true)]), "XML is not valid utf-16le"],
    [
      "a declaration that contradicts the UTF-8 byte order mark",
      bytes([0xef, 0xbb, 0xbf], '<?xml version="1.0" encoding="ISO-8859-1"?><a/>'),
      "XML encoding ISO-8859-1 contradicts the byte order mark (utf-8)",
    ],
    [
      "UTF-16BE declared behind a UTF-16LE byte order mark",
      new Uint8Array([0xff, 0xfe, ...utf16('<?xml version="1.0" encoding="UTF-16BE"?><a/>', true)]),
      "XML encoding UTF-16BE contradicts the byte order mark (utf-16le)",
    ],
    [
      "UTF-16LE declared behind a UTF-16BE byte order mark",
      new Uint8Array([0xfe, 0xff, ...utf16('<?xml version="1.0" encoding="UTF-16LE"?><a/>', false)]),
      "XML encoding UTF-16LE contradicts the byte order mark (utf-16be)",
    ],
    // TextDecoder reads these labels as UTF-16LE; libxml2 reads some of them in the other byte order
    ...["UCS-2", "ISO-10646-UCS-2", "unicode", "csUnicode", "unicodeFEFF"].flatMap((label): [string, Uint8Array, string][] => [
      [
        `${label} behind a UTF-16LE byte order mark`,
        new Uint8Array([0xff, 0xfe, ...utf16(`<?xml version="1.0" encoding="${label}"?><a/>`, true)]),
        `XML encoding ${label} contradicts the byte order mark (utf-16le)`,
      ],
      [
        `${label} behind a UTF-16BE byte order mark`,
        new Uint8Array([0xfe, 0xff, ...utf16(`<?xml version="1.0" encoding="${label}"?><a/>`, false)]),
        `XML encoding ${label} contradicts the byte order mark (utf-16be)`,
      ],
    ]),
    [
      "a declaration that contradicts the UTF-16 byte order mark",
      new Uint8Array([0xff, 0xfe, ...utf16('<?xml version="1.0" encoding="UTF-8"?><a/>', true)]),
      "XML encoding UTF-8 contradicts the byte order mark (utf-16le)",
    ],
    [
      "a declaration that does not end within the first KB",
      bytes(`<?xml version="1.0"${" ".repeat(2000)}?><a/>`),
      "XML declaration does not end within the first 1024 bytes",
    ],
  ])("rejects %s", (_what, input, message) => {
    expect(() => decodeXmlBytes(input)).toThrow(new EInvoiceParseError(message));
  });
});
