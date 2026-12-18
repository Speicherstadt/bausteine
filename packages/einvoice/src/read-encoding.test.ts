import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { decodeXmlBytes } from "./pdf-attachment.ts";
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

async function pdfWith(attachments: Record<string, Uint8Array>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage();
  for (const [name, xml] of Object.entries(attachments)) await doc.attach(xml, name, { mimeType: "text/xml" });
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
    ["EBCDIC", new Uint8Array([0x4c, 0x6f, 0xa7, 0x94, 0x93]), "Unsupported XML encoding EBCDIC"],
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
