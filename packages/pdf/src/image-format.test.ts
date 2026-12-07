import { describe, expect, it } from "vitest";
import { type Bitmap, encodeImage } from "./image-format.ts";

/** A bitmap of RGB pixels, `colour` gives the grey value of each */
function bitmap(width: number, height: number, colour: (x: number, y: number) => number, padding = 0): Bitmap {
  const stride = width * 3 + padding;
  const pixels = new Uint8Array(stride * height).fill(7);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.fill(colour(x, y), y * stride + x * 3, y * stride + x * 3 + 3);
  }
  return { pixels, width, height, stride, components: 3 };
}

/** Which files were written for the bitmap and which one was taken, a PNG of `png` bytes and a JPEG of `jpeg` */
function encode(bitmap: Bitmap, sizes = { png: 100, jpeg: 100 }): { written: string[]; type: string; bytes: number } {
  const written: string[] = [];
  const write = (format: "png" | "jpeg") => (): Uint8Array => {
    written.push(format);
    return new Uint8Array(sizes[format]);
  };
  const image = encodeImage(bitmap, { png: write("png"), jpeg: write("jpeg") });
  return { written, type: image.type, bytes: image.bytes.byteLength };
}

/** Text: the JPEG is not written */
const PNG = { written: ["png"], type: "image/png" };
/** A picture: the PNG is not written */
const JPEG = { written: ["jpeg"], type: "image/jpeg" };
/** In between both are written; of the same size, the PNG is taken */
const BOTH = { written: ["png", "jpeg"], type: "image/png" };

const noise = (x: number, y: number): number => (x * 37 + y * 11) % 256;

describe("PNG or JPEG for a page image", () => {
  it("keeps a page of one colour a PNG", () => {
    expect(encode(bitmap(90, 40, () => 255))).toMatchObject(PNG);
  });

  it("keeps a page of text a PNG: most pixels are paper like their neighbour", () => {
    // A stroke of two pixels every twenty: one pixel in ten differs from the one before
    expect(encode(bitmap(100, 40, (x) => (x % 20 < 2 ? 0 : 255)))).toMatchObject(PNG);
  });

  it("makes a page whose pixels all differ from their neighbour a JPEG, like a scan", () => {
    expect(encode(bitmap(90, 40, noise))).toMatchObject(JPEG);
  });

  it("writes both where more than an eighth of the pixels differ", () => {
    // 81 pixels have 80 neighbours to the left. A new grey every eight pixels: 10 of 80 differ, that is still text
    const steps = (x: number): number => Math.floor(x / 8);
    expect(encode(bitmap(81, 8, steps))).toMatchObject(PNG);
    // The last pixel of the first step in another grey: it differs from the one before it, the one after it differed already
    expect(encode(bitmap(81, 8, (x) => (x === 7 ? 99 : steps(x))))).toMatchObject(BOTH);
  });

  it("writes the JPEG alone where more than two thirds of the pixels differ", () => {
    // 91 pixels have 90 neighbours to the left. Every third pixel like the one before: 60 of 90 differ, both are written
    const pairs = (x: number): number => (x % 3 === 0 ? 0 : 1);
    expect(encode(bitmap(91, 8, pairs))).toMatchObject(BOTH);
    // The second pixel of the first pair in another grey: it differs from the one before it, the one after it differed already
    expect(encode(bitmap(91, 8, (x) => (x === 2 ? 99 : pairs(x))))).toMatchObject(JPEG);
  });

  it("takes the JPEG where both are written and the PNG has at least twice its size", () => {
    // A new grey every two pixels: half of them differ
    const half = bitmap(90, 8, (x) => Math.floor(x / 2));
    expect(encode(half, { png: 200, jpeg: 100 })).toEqual({ written: ["png", "jpeg"], type: "image/jpeg", bytes: 100 });
    expect(encode(half, { png: 199, jpeg: 100 })).toEqual({ written: ["png", "jpeg"], type: "image/png", bytes: 199 });
    // A JPEG larger than the PNG, as of small print
    expect(encode(half, { png: 100, jpeg: 130 })).toEqual({ written: ["png", "jpeg"], type: "image/png", bytes: 100 });
  });

  it("writes a PNG where a side has more pixels than a JPEG holds, however restless the page", () => {
    expect(encode(bitmap(65500, 1, noise))).toMatchObject(JPEG);
    expect(encode(bitmap(65501, 1, noise))).toMatchObject(PNG);
    expect(encode(bitmap(2, 65500, noise))).toMatchObject(JPEG);
    expect(encode(bitmap(2, 65501, noise))).toMatchObject(PNG);
    // Half of the pixels differ, where both files are written: the JPEG is not, writing it would fail
    expect(encode(bitmap(65501, 1, (x) => Math.floor(x / 2)))).toMatchObject(PNG);
    expect(encode(bitmap(3, 65501, (x) => (x < 2 ? 0 : 1)))).toMatchObject(PNG);
  });

  it("sees a difference in one colour channel alone", () => {
    const tinted = bitmap(90, 8, () => 200);
    for (let x = 0; x < 90; x += 2) (tinted.pixels as Uint8Array)[x * 3 + 2] = 201;
    expect(encode(tinted)).toMatchObject(JPEG);
  });

  it("keeps a page of one colour a PNG when the colour is no grey: a pixel is compared with the pixel left of it, not with the byte", () => {
    const orange = bitmap(90, 40, () => 0);
    for (let at = 0; at < orange.pixels.length; at++) (orange.pixels as Uint8Array)[at] = [230, 120, 20][at % 3] ?? 0;
    expect(encode(orange)).toMatchObject(PNG);
  });

  it("looks at rows down the whole page, not at the top alone", () => {
    // White paper above a picture, and a strip of picture above white paper
    expect(encode(bitmap(90, 160, (x, y) => (y < 8 ? 255 : noise(x, y))))).toMatchObject(JPEG);
    expect(encode(bitmap(90, 160, (x, y) => (y < 8 ? noise(x, y) : 255)))).toMatchObject(PNG);
  });

  it("takes a pixel to be as many bytes as the bitmap says: one of grey, four with alpha", () => {
    // A new grey every ten pixels, one pixel in ten differs: read as three bytes a pixel, a third of them would
    const grey = Uint8Array.from({ length: 100 * 40 }, (_, at) => Math.floor((at % 100) / 10));
    expect(encode({ pixels: grey, width: 100, height: 40, stride: 100, components: 1 })).toMatchObject(PNG);
    // One colour all over, no pixel differs: read as three bytes a pixel, every one would
    const rgba = Uint8Array.from({ length: 90 * 40 * 4 }, (_, at) => [230, 120, 20, 255][at % 4] ?? 0);
    expect(encode({ pixels: rgba, width: 90, height: 40, stride: 360, components: 4 })).toMatchObject(PNG);
  });

  it("does not compare the first pixel of a row with the bytes that pad the row before", () => {
    expect(encode(bitmap(2, 40, () => 255, 5))).toMatchObject(PNG);
    expect(encode(bitmap(1, 40, (_x, y) => y))).toMatchObject(PNG);
  });
});
