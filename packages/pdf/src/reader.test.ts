import { fileURLToPath } from "node:url";
import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import { FIRST_BASELINE, FONT_SIZE, LEFT, scanPdf, textPdf } from "./testing/pdf.ts";
import { closingReaders, codeOf, counted, FAKE_WORKER, MIB, source } from "./testing/readers.ts";

/** Widths of Helvetica in thousandths of the font size (Adobe font metrics); the test PDF sets its text in it */
const HELVETICA: Record<string, number> = { R: 722, N: 722, e: 556, c: 500, h: 556, n: 556, u: 556, g: 556, r: 333, ".": 278, " ": 278, "-": 333 };
const widthOf = (text: string): number => ([...text].reduce((sum, char) => sum + (HELVETICA[char] ?? 556), 0) * FONT_SIZE) / 1000;

const reader = closingReaders();

function encrypted(bytes: Uint8Array): Uint8Array {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf") as mupdf.PDFDocument;
  try {
    return doc.saveToBuffer("encrypt=aes-256,user-password=geheim,owner-password=geheim").asUint8Array().slice();
  } finally {
    doc.destroy();
  }
}

/** Width and height from the frame header of a JPEG (SOF0 or SOF2); the segments before it each say their length */
function jpegSize(bytes: Uint8Array): [number, number] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 2; at + 9 <= bytes.length; at += 2 + view.getUint16(at + 2)) {
    const marker = view.getUint16(at);
    if (marker === 0xffc0 || marker === 0xffc2) return [view.getUint16(at + 7), view.getUint16(at + 5)];
  }
  throw new Error("no frame header");
}

/** The page as the worker renders it, written as PNG by MuPDF itself: what the image of the reader is measured against */
function pngOf(bytes: Uint8Array, width: number): Uint8Array {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  try {
    const page = doc.loadPage(0);
    const [x0, , x1] = page.getBounds();
    const scale = width / (x1 - x0);
    return page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true).asPNG();
  } finally {
    doc.destroy();
  }
}

const WORDS =
  "Rechnung Betrag Leistung Kunde Vertrag Haftung Zahlung Frist Lieferung und der die das von mit bei nach Absatz Satz Nummer gilt nicht wenn soweit 14 30 2026 19 % EUR";

/** A page filled with text from a fixed seed, no line like another. textPdf sets 11 pt: on a page larger than A4 by 11 / 8 that is 8 pt on A4 */
function smallPrint(): Uint8Array {
  const words = WORDS.split(" ");
  let seed = 2155;
  const word = (): string => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return words[(seed >>> 16) % words.length] ?? "und";
  };
  const [width, height] = [Math.round((595 * 11) / 8), Math.round((842 * 11) / 8)];
  const line = (): string => {
    let text = "";
    while (text.length < (width - 100) / 5.3) text += `${word()} `;
    return text.trim();
  };
  return textPdf([{ box: [0, 0, width, height], lines: Array.from({ length: Math.floor((height - 100) / 14) }, line) }]);
}

const invoice = textPdf([{ lines: ["Rechnung Nr. 2026-0042", "Netto 100,00"] }, { lines: ["Seite 2"], box: [0, 0, 300, 400] }]);

describe("reading a PDF", () => {
  it("counts all pages and reuses the document when measuring the first five", async () => {
    const pdf = counted("long", textPdf(Array.from({ length: 80 }, () => ({ lines: [] }))));
    const read = reader({ maxPages: 5 });
    expect(await read.pageCount(pdf.source)).toBe(80);
    const info = await read.info(pdf.source);
    expect(info.pages).toBe(80);
    expect(info.sizes).toHaveLength(5);
    expect(pdf.loads()).toBe(1);
  });

  it("counts pages without loading or measuring any of them", async () => {
    const worker = fileURLToPath(new URL("./testing/worker-without-pages.ts", import.meta.url));
    const read = reader({ workerCommand: [process.execPath, worker] });
    const pdf = source("invoice", invoice);
    expect(await read.pageCount(pdf)).toBe(2);
    // Control: asking for sizes must hit the disabled page access in the same worker.
    expect(await codeOf(read.info(pdf))).toBe("unreadable");
  });

  it("counts the pages and gives their sizes in points", async () => {
    expect(await reader().info(source("invoice", invoice))).toEqual({
      pages: 2,
      sizes: [
        { width: 595, height: 842 },
        { width: 300, height: 400 },
      ],
    });
  });

  it("Angriff: a document of more pages than allowed gives sizes for the first only, and still the full count", async () => {
    expect(await reader({ maxPages: 1 }).info(source("invoice", invoice))).toEqual({ pages: 2, sizes: [{ width: 595, height: 842 }] });
  });

  it("renders a page as PNG in the wanted width", async () => {
    const image = await reader().pageImage(source("invoice", invoice), 1, 400);
    expect(image.type).toBe("image/png");
    expect([...image.bytes.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(image.width).toBe(400);
    expect(image.height).toBeGreaterThanOrEqual(566);
    expect(image.height).toBeLessThanOrEqual(567);
    // What the reader reports is what the file says (IHDR: width and height from byte 16)
    const header = new DataView(image.bytes.buffer, image.bytes.byteOffset);
    expect([header.getUint32(16), header.getUint32(20)]).toEqual([image.width, image.height]);
  });

  it("renders a page that is a picture, like a scan in colour, as JPEG: a PNG of it would be several times the size", async () => {
    const image = await reader().pageImage(source("scan", scanPdf("colour")), 1, 240);
    expect(image.type).toBe("image/jpeg");
    expect([...image.bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
    expect(image.width).toBe(240);
    expect(jpegSize(image.bytes)).toEqual([image.width, image.height]);
  });

  it("keeps a scan in black and white a PNG: there it is the smaller file", async () => {
    const image = await reader().pageImage(source("fax", scanPdf("black and white")), 1, 240);
    expect(image.type).toBe("image/png");
    expect([...image.bytes.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
  });

  it("judges a page by its rows from top to bottom: white paper above a picture does not keep it a PNG", async () => {
    // The upper quarter is white, and so is the first row: the rows of the bitmap are read as long as they are
    const image = await reader().pageImage(source("picture below", scanPdf("colour", 0.75)), 1, 240);
    expect(image.type).toBe("image/jpeg");
  });

  it("keeps a page full of small print a PNG: its JPEG would be the larger file, and not exact", async () => {
    const page = smallPrint();
    const image = await reader().pageImage(source("small print", page), 1, 600);
    expect(image.type).toBe("image/png");
    expect(image.bytes.length).toBeLessThanOrEqual(pngOf(page, 600).length);
  });

  it("makes a page half covered by a picture a JPEG: it is less than half the size of the PNG", async () => {
    const page = scanPdf("colour", 0.5);
    const image = await reader().pageImage(source("half picture", page), 1, 240);
    expect(image.type).toBe("image/jpeg");
    expect(image.bytes.length * 2).toBeLessThanOrEqual(pngOf(page, 240).length);
  });

  it("renders a picture with more pixels a side than a JPEG holds as PNG", async () => {
    // 2 × 14400 pt in 10 pixels of width are 72000 pixels of height
    const image = await reader().pageImage(source("strip", scanPdf("colour", 1, [0, 0, 2, 14400])), 1, 10);
    expect(image.type).toBe("image/png");
    expect(image.height).toBeGreaterThan(65500);
  });

  it("renders it as PNG too where the picture takes half of the page: there both files would be written, and the JPEG would fail", async () => {
    const image = await reader().pageImage(source("half strip", scanPdf("colour", 0.5, [0, 0, 2, 14400])), 1, 10);
    expect(image.type).toBe("image/png");
    expect(image.height).toBeGreaterThan(65500);
  });

  it("gives the words of a line with their place on the page", async () => {
    const page = await reader().pageText(source("invoice", invoice), 1);
    expect(page).toMatchObject({ width: 595, height: 842, truncated: false });
    expect(page.lines.map((line) => line.words.map((word) => word.text))).toEqual([
      ["Rechnung", "Nr.", "2026-0042"],
      ["Netto", "100,00"],
    ]);
    const [first, second, third] = page.lines[0]?.words ?? [];
    expect(page.lines[0]?.rotation).toBe(0);
    expect(first?.x).toBeCloseTo(LEFT, 1);
    expect(first?.width).toBeCloseTo(widthOf("Rechnung"), 1);
    expect(second?.x).toBeCloseTo(LEFT + widthOf("Rechnung "), 1);
    expect(second?.width).toBeCloseTo(widthOf("Nr."), 1);
    expect(third?.x).toBeCloseTo(LEFT + widthOf("Rechnung Nr. "), 1);
    // The box stands on the baseline and is about as high as the font
    expect(first?.y).toBeLessThan(FIRST_BASELINE);
    expect((first?.y ?? 0) + (first?.height ?? 0)).toBeGreaterThan(FIRST_BASELINE);
    expect(first?.height).toBeGreaterThan(FONT_SIZE * 0.9);
    expect(first?.height).toBeLessThan(FONT_SIZE * 1.6);
    expect(page.lines[1]?.words[0]?.y).toBeCloseTo((first?.y ?? 0) + 14, 1);
  });

  it("places the words of a turned page (/Rotate) as the page is displayed", async () => {
    const turned = source("turned", textPdf([{ lines: ["Rechnung"], rotate: 90 }]));
    const read = reader();
    expect((await read.info(turned)).sizes).toEqual([{ width: 842, height: 595 }]);
    const page = await read.pageText(turned, 1);
    expect(page).toMatchObject({ width: 842, height: 595 });
    const [line] = page.lines;
    // Turned clockwise, the line runs downwards, 50 pt from the top; its baseline lies 62 pt from the right edge
    expect(line?.rotation).toBe(90);
    const word = line?.words[0];
    expect(word?.y).toBeCloseTo(LEFT, 1);
    expect(word?.height).toBeCloseTo(widthOf("Rechnung"), 1);
    expect(word?.x).toBeLessThan(842 - FIRST_BASELINE);
    expect((word?.x ?? 0) + (word?.width ?? 0)).toBeGreaterThan(842 - FIRST_BASELINE);
  });

  it("measures from the corner of a page box that does not start at zero", async () => {
    const shifted = source("shifted", textPdf([{ lines: ["Rechnung"], box: [100, 200, 695, 1042] }]));
    const page = await reader().pageText(shifted, 1);
    expect(page).toMatchObject({ width: 595, height: 842 });
    const word = page.lines[0]?.words[0];
    expect(word?.x).toBeCloseTo(LEFT, 1);
    expect(word?.y).toBeLessThan(FIRST_BASELINE);
    expect((word?.y ?? 0) + (word?.height ?? 0)).toBeGreaterThan(FIRST_BASELINE);
  });

  it("returns diagonal text separately on request, preserving case and page numbers", async () => {
    const pdf = source(
      "diagonal",
      textPdf([
        { lines: ["Firma"], diagonal: "Entwurf einer Zeichnung" },
        { lines: [], diagonal: "ENTWURF" },
        { lines: ["Rechnung"], diagonal: "Musterfirma" },
        { lines: [] },
      ]),
    );
    const read = reader();
    const options = { includeDiagonal: true };
    const first = await read.pageText(pdf, 1, options);
    expect(first.diagonalLines).toEqual(["Entwurf einer Zeichnung"]);
    expect(first.lines.map((line) => line.words.map((word) => word.text))).toEqual([["Firma"]]);
    expect((await read.pageText(pdf, 2, options)).diagonalLines).toEqual(["ENTWURF"]);
    expect((await read.pageText(pdf, 3, options)).diagonalLines).toEqual(["Musterfirma"]);
    expect((await read.pageText(pdf, 4, options)).diagonalLines).toEqual([]);
    const ordinary = await read.pageText(pdf, 1);
    expect(ordinary.lines).toEqual(first.lines);
    expect(ordinary).not.toHaveProperty("diagonalLines");
  });

  it("counts diagonal words against the same page limit only when requested", async () => {
    const pdf = source("limited", textPdf([{ lines: ["Firma"], diagonal: "Zwei Worte" }]));
    const read = reader({ maxWords: 2 });
    expect((await read.pageText(pdf, 1)).truncated).toBe(false);
    expect(await read.pageText(pdf, 1, { includeDiagonal: true })).toMatchObject({ diagonalLines: ["Zwei"], truncated: true });
  });

  it("gives no lines for a page without text, as a scan is", async () => {
    expect(await reader().pageText(source("scan", textPdf([{ lines: [] }])), 1)).toEqual({ width: 595, height: 842, lines: [], truncated: false });
  });

  it("cuts a page with more words than allowed and says so", async () => {
    const page = await reader({ maxWords: 2 }).pageText(source("invoice", invoice), 1);
    expect(page.lines.flatMap((line) => line.words.map((word) => word.text))).toEqual(["Rechnung", "Nr."]);
    expect(page.truncated).toBe(true);
  });

  it("Angriff: markup in the text of the PDF comes back as plain text", async () => {
    const page = await reader().pageText(source("markup", textPdf([{ lines: ['<img src=x onerror="alert(1)">'] }])), 1);
    expect(page.lines[0]?.words.map((word) => word.text)).toEqual(["<img", "src=x", 'onerror="alert(1)">']);
  });

  it("reads a PDF of several megabytes", async () => {
    const large = textPdf([{ lines: ["Anlage"], padding: 8 * MIB }]);
    expect(large.byteLength).toBeGreaterThan(8 * MIB);
    const page = await reader().pageText(source("large", large), 1);
    expect(page.lines[0]?.words[0]?.text).toBe("Anlage");
  });

  it("takes Infinity as no limit: all sizes, all words, and the largest image the pixels allow", async () => {
    const pdf = source("invoice", invoice);
    const unlimited = reader({ maxPages: Number.POSITIVE_INFINITY, maxWords: Number.POSITIVE_INFINITY, maxPixels: Number.POSITIVE_INFINITY });
    expect((await unlimited.info(pdf)).sizes).toHaveLength(2);
    const page = await unlimited.pageText(pdf, 1);
    expect(page.lines.flatMap((line) => line.words.map((word) => word.text))).toEqual(["Rechnung", "Nr.", "2026-0042", "Netto", "100,00"]);
    expect(page.truncated).toBe(false);
    expect((await unlimited.pageImage(pdf, 2, 150)).width).toBe(150);
    // A4 within 250,000 pixels is about 420 wide
    const image = await reader({ maxPixels: 250_000 }).pageImage(pdf, 1, Number.POSITIVE_INFINITY);
    expect(image.width * image.height).toBeLessThanOrEqual(250_000);
    expect(image.width).toBeGreaterThan(400);
  });

  it("serves calls made at the same time one after the other", async () => {
    const read = reader();
    const both = source("invoice", invoice);
    const [info, image, text] = await Promise.all([read.info(both), read.pageImage(both, 2, 150), read.pageText(both, 2)]);
    expect(info.pages).toBe(2);
    expect([image.width, image.height]).toEqual([150, 200]);
    expect(text.lines[0]?.words.map((word) => word.text)).toEqual(["Seite", "2"]);
  });
});

describe("documents the worker holds", () => {
  it("loads a document once for all its pages", async () => {
    const read = reader();
    const held = counted("invoice", invoice);
    await read.info(held.source);
    await read.pageText(held.source, 1);
    await read.pageImage(held.source, 2, 100);
    expect(held.loads()).toBe(1);
  });

  it("loads a document again that the worker dropped for newer ones", async () => {
    const read = reader();
    const first = counted("first", invoice);
    await read.info(first.source);
    await read.info(source("second", textPdf([{ lines: ["zwei"] }])));
    await read.info(source("third", textPdf([{ lines: ["drei"] }])));
    expect((await read.pageText(first.source, 2)).lines[0]?.words[0]?.text).toBe("Seite");
    expect(first.loads()).toBe(2);
  });

  it("sends a document along again that the worker has dropped for two newer ones, without being asked for it", async () => {
    const read = reader({ workerCommand: FAKE_WORKER });
    // The fake worker answers 1 when the document came with the request and 0 when it did not
    expect((await read.info(source("sent? first"))).pages).toBe(1);
    expect((await read.info(source("sent? first"))).pages).toBe(0);
    await read.info(source("second"));
    await read.info(source("third"));
    expect((await read.info(source("sent? first"))).pages).toBe(1);
  });

  it("passes on what `load` throws and goes on with the next call", async () => {
    const read = reader();
    const gone = new Error("not in the store");
    const failed = read.info({
      key: "gone",
      load: () => {
        throw gone;
      },
    });
    const next = read.info(source("invoice", invoice));
    await expect(failed).rejects.toBe(gone);
    expect((await next).pages).toBe(2);
  });
});

describe("files the reader refuses", () => {
  it("Angriff: a file that is no PDF is unreadable, and the message says nothing about it", async () => {
    const read = reader();
    const noise = Uint8Array.from({ length: 4096 }, (_, index) => (index * 7919) % 251);
    const html = new TextEncoder().encode("<!doctype html><title>Rechnung</title><p>Kein PDF, geheim-4711</p>");
    await expect(read.info(source("noise", noise))).rejects.toMatchObject({ name: "PdfError", code: "unreadable", message: "The PDF could not be read" });
    await expect(read.pageText(source("html", html), 1)).rejects.toMatchObject({ code: "unreadable", message: "The PDF could not be read" });
    expect(await codeOf(read.pageImage(source("empty", new Uint8Array(0)), 1, 100))).toBe("unreadable");
  });

  it("takes a damaged PDF and a PDF without pages as unreadable: there is nothing to show", async () => {
    const read = reader();
    const cut = textPdf([{ lines: ["Rechnung 4711"] }]).subarray(0, 40);
    expect(await codeOf(read.info(source("cut", cut)))).toBe("unreadable");
    expect(await codeOf(read.info(source("no pages", textPdf([]))))).toBe("unreadable");
    expect(await codeOf(read.pageCount(source("cut", cut)))).toBe("unreadable");
    expect(await codeOf(read.pageCount(source("no pages", textPdf([]))))).toBe("unreadable");
  });

  it("Angriff: a web page that carries the mark of a PDF in its first bytes is not laid out as a web page", async () => {
    const polyglot = new TextEncoder().encode("<!-- %PDF-1.4 --><!doctype html><title>Rechnung</title><p>Kein PDF, geheim-4711</p>");
    const read = reader();
    expect(await codeOf(read.info(source("polyglot", polyglot)))).toBe("unreadable");
    expect(await codeOf(read.pageText(source("polyglot", polyglot), 1))).toBe("unreadable");
  });

  it("Angriff: an image handed in as PDF is not opened as another format", async () => {
    const read = reader();
    const png = await read.pageImage(source("invoice", invoice), 1, 100);
    const jpeg = await read.pageImage(source("scan", scanPdf("colour")), 1, 100);
    expect([png.type, jpeg.type]).toEqual(["image/png", "image/jpeg"]);
    expect(await codeOf(read.info(source("png", png.bytes)))).toBe("unreadable");
    expect(await codeOf(read.info(source("jpeg", jpeg.bytes)))).toBe("unreadable");
  });

  it("Angriff: a PDF with a password is refused as such", async () => {
    const read = reader();
    const locked = source("locked", encrypted(invoice));
    expect(await codeOf(read.info(locked))).toBe("password");
    expect(await codeOf(read.pageCount(locked))).toBe("password");
    expect(await codeOf(read.pageText(locked, 1))).toBe("password");
  });

  it("Angriff: a page the document does not have", async () => {
    const read = reader();
    const pdf = source("invoice", invoice);
    for (const page of [0, 3, -1, 1.5, Number.NaN, 1e12]) expect(await codeOf(read.pageText(pdf, page)), String(page)).toBe("page");
    expect(await codeOf(read.pageImage(pdf, 3, 100))).toBe("page");
  });

  it("Angriff: a page of 200 by 200 inches asked for at a huge width stays within the pixel limit", async () => {
    const huge = source("huge", textPdf([{ lines: ["x"], box: [0, 0, 14_400, 14_400] }]));
    const image = await reader({ maxPixels: 250_000 }).pageImage(huge, 1, 1_000_000);
    expect(image.width * image.height).toBeLessThanOrEqual(250_000);
    expect(image.width).toBeGreaterThan(450);
  });

  it("Angriff: a file larger than allowed never reaches the worker", async () => {
    const read = reader({ maxBytes: invoice.byteLength - 1, workerCommand: FAKE_WORKER });
    await expect(read.info(source("big", invoice))).rejects.toMatchObject({ code: "too-large" });
    // The fake worker would have answered with a page count
    expect((await reader({ maxBytes: invoice.byteLength, workerCommand: FAKE_WORKER }).info(source("fits", invoice))).pages).toBeGreaterThan(0);
  });

  it("refuses a width below one pixel before anything is read", async () => {
    const pdf = counted("invoice", invoice);
    await expect(reader().pageImage(pdf.source, 1, 0)).rejects.toBeInstanceOf(RangeError);
    await expect(reader().pageImage(pdf.source, 1, Number.NaN)).rejects.toBeInstanceOf(RangeError);
    expect(pdf.loads()).toBe(0);
  });
});
