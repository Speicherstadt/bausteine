import * as mupdf from "mupdf";
import { describe, expect, it } from "vitest";
import type { PageImage, PageImageOptions } from "./index.ts";
import { scanPdf, textPdf } from "./testing/pdf.ts";
import { closingReaders, counted, source } from "./testing/readers.ts";

const reader = closingReaders();
const pair = source("portrait and landscape", textPdf([{ lines: ["Test"] }, { lines: ["Test"], rotate: 90 }]));

function checkPng(image: PageImage, width: number, height: number) {
  expect([image.type, image.width, image.height]).toEqual(["image/png", width, height]);
  expect([...image.bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  const header = new DataView(image.bytes.buffer, image.bytes.byteOffset, image.bytes.byteLength);
  expect([header.getUint32(16), header.getUint32(20)]).toEqual([width, height]);
}

describe("rendering to a specified size", () => {
  it("uses the displayed long edge and rounds the other edge once", async () => {
    const read = reader();
    const options = { longestEdge: 1600, format: "png" } as const;
    checkPng(await read.pageImage(pair, 1, options), 1131, 1600);
    checkPng(await read.pageImage(pair, 2, options), 1600, 1131);
  });

  it("rounds a half pixel up even when the scale alone cannot be represented exactly", async () => {
    const page = source("half pixel", textPdf([{ lines: ["Test"], box: [0, 0, 182, 448] }]));
    // 182 points at a scale of 1200/448 give exactly 487.5 pixels.
    checkPng(await reader().pageImage(page, 1, { longestEdge: 1200, format: "png" }), 488, 1200);
  });

  it("converts both displayed dimensions independently at 200 dpi", async () => {
    const read = reader();
    const options = { dpi: 200, format: "png" } as const;
    checkPng(await read.pageImage(pair, 1, options), 1653, 2339);
    checkPng(await read.pageImage(pair, 2, options), 2339, 1653);
  });

  it("writes the requested resolution into the PNG", async () => {
    const result = await reader().pageImage(pair, 1, { dpi: 144, format: "png" });
    const image = new mupdf.Image(result.bytes);
    try {
      expect([image.getXResolution(), image.getYResolution()]).toEqual([144, 144]);
    } finally {
      image.destroy();
    }
  });

  it("does not lose the colour of a single pixel to JPEG on a noisy scan", async () => {
    const bytes = scanPdf("colour", 1, [0, 0, 240, 340]);
    const scan = source("scan", bytes);
    const read = reader();
    expect((await read.pageImage(scan, 1, 240)).type).toBe("image/jpeg");
    expect((await read.pageImage(scan, 1, { width: 240 })).type).toBe("image/jpeg");
    const result = await read.pageImage(scan, 1, { width: 240, format: "png" });
    checkPng(result, 240, 340);
    const doc = mupdf.Document.openDocument(bytes, "application/pdf");
    const page = doc.loadPage(0);
    const reference = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false, true);
    try {
      expect(Buffer.from(result.bytes).equals(reference.asPNG())).toBe(true);
    } finally {
      reference.destroy();
      page.destroy();
      doc.destroy();
    }
  });

  it("Angriff: refuses exact images over the pixel budget without killing the worker or shrinking the result", async () => {
    const read = reader({ maxPixels: 595 * 842 });
    for (const size of [{ dpi: 73 }, { longestEdge: 843 }, { width: 1e9 }, { dpi: Number.MAX_VALUE }]) {
      await expect(read.pageImage(pair, 1, size)).rejects.toMatchObject({ code: "too-large" });
    }
    checkPng(await read.pageImage(pair, 1, { dpi: 72 }), 595, 842);
    const small = await read.pageImage(pair, 1, 1600);
    expect(small.width * small.height).toBeLessThanOrEqual(595 * 842);
  });

  it("keeps at least one pixel on the shorter edge of a very narrow page", async () => {
    const receipt = source("receipt", textPdf([{ box: [0, 0, 2, 14400], lines: [] }]));
    checkPng(await reader().pageImage(receipt, 1, { longestEdge: 160, format: "png" }), 1, 160);
  });

  it("refuses ambiguous sizes, invalid dimensions and unknown formats before loading", async () => {
    const read = reader();
    const pdf = counted("bad");
    for (const options of [
      {},
      { width: 0 },
      { longestEdge: 1.5 },
      { dpi: -10 },
      { dpi: Infinity },
      { width: NaN },
      { width: 10, dpi: 72 },
      { longestEdge: 12, width: 2 },
      { width: 10, format: "gif" },
    ]) {
      await expect(read.pageImage(pdf.source, 1, options as PageImageOptions)).rejects.toBeInstanceOf(RangeError);
    }
    expect(pdf.loads()).toBe(0);
  });
});
