import { describe, expect, it } from "vitest";
import { type Bitmap, imageType } from "./image-format.ts";

/** A bitmap of RGB pixels, `colour` gives the grey value of each */
function bitmap(width: number, height: number, colour: (x: number, y: number) => number, padding = 0): Bitmap {
  const stride = width * 3 + padding;
  const pixels = new Uint8Array(stride * height).fill(7);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) pixels.fill(colour(x, y), y * stride + x * 3, y * stride + x * 3 + 3);
  }
  return { pixels, width, height, stride, components: 3 };
}

describe("PNG or JPEG for a page image", () => {
  it("keeps a page of one colour a PNG", () => {
    expect(imageType(bitmap(90, 40, () => 255))).toBe("image/png");
  });

  it("keeps a page of text a PNG: most pixels are paper like their neighbour", () => {
    // A stroke every fifth pixel: two changes in five pixels would be too many, one in five is not
    expect(imageType(bitmap(100, 40, (x) => (x % 10 < 2 ? 0 : 255)))).toBe("image/png");
  });

  it("makes a page whose pixels all differ from their neighbour a JPEG, like a scan", () => {
    expect(imageType(bitmap(90, 40, (x, y) => (x * 37 + y * 11) % 256))).toBe("image/jpeg");
  });

  it("needs more than a third of the pixels to differ", () => {
    // 91 pixels have 90 neighbours to the left. A new grey every three pixels: 30 of 90 differ, with one more it is a JPEG
    const steps = (x: number): number => Math.floor(x / 3);
    expect(imageType(bitmap(91, 8, steps))).toBe("image/png");
    expect(imageType(bitmap(91, 8, (x) => (x === 1 ? 99 : steps(x))))).toBe("image/jpeg");
  });

  it("sees a difference in one colour channel alone", () => {
    const tinted = bitmap(90, 8, () => 200);
    for (let x = 0; x < 90; x += 2) (tinted.pixels as Uint8Array)[x * 3 + 2] = 201;
    expect(imageType(tinted)).toBe("image/jpeg");
  });

  it("does not compare the first pixel of a row with the bytes that pad the row before", () => {
    expect(imageType(bitmap(2, 40, () => 255, 5))).toBe("image/png");
    expect(imageType(bitmap(1, 40, (_x, y) => y))).toBe("image/png");
  });
});
