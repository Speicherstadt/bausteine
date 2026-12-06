import { describe, expect, it } from "vitest";
import { imageWidth } from "./image-size.ts";

const A4 = { width: 595, height: 842 };

/** Pixels of the image at this width, with the row and column the renderer may add */
const pixels = (page: { width: number; height: number }, width: number): number => (width + 1) * (Math.ceil((width * page.height) / page.width) + 1);

describe("imageWidth", () => {
  it("keeps the wanted width when the image fits, without the fraction", () => {
    expect(imageWidth(A4, 1200, 16_000_000)).toBe(1200);
    expect(imageWidth(A4, 800.7, 16_000_000)).toBe(800);
  });

  it.each([
    ["A4", A4],
    ["a square of 200 inches", { width: 14_400, height: 14_400 }],
    ["a till receipt 80 mm wide and 3 m long", { width: 227, height: 8504 }],
    ["a banner a million points wide and one high", { width: 1_000_000, height: 1 }],
    ["a page a billion points wide", { width: 1e9, height: 1 }],
  ])("Angriff: %s asked for at a huge width stays within the pixel limit and uses most of it", (_name, page) => {
    const maxPixels = 1_000_000;
    const width = imageWidth(page, 1e12, maxPixels);
    expect(width).not.toBeNull();
    expect(pixels(page, width ?? 0)).toBeLessThanOrEqual(maxPixels);
    expect(pixels(page, width ?? 0)).toBeGreaterThan(maxPixels * 0.8);
  });

  it("Angriff: a page so tall that one pixel of width exceeds the limit gets no image", () => {
    expect(imageWidth({ width: 1, height: 1e9 }, 100, 1_000_000)).toBeNull();
  });

  it("Angriff: a page without area or with a size that is not a number gets no image", () => {
    expect(imageWidth({ width: 0, height: 842 }, 100, 1_000_000)).toBeNull();
    expect(imageWidth({ width: 595, height: -842 }, 100, 1_000_000)).toBeNull();
    expect(imageWidth({ width: Number.NaN, height: 842 }, 100, 1_000_000)).toBeNull();
    expect(imageWidth({ width: Number.POSITIVE_INFINITY, height: 842 }, 100, 1_000_000)).toBeNull();
  });

  it("returns null for a wanted width below one pixel", () => {
    expect(imageWidth(A4, 0.4, 1_000_000)).toBeNull();
    expect(imageWidth(A4, Number.NaN, 1_000_000)).toBeNull();
  });
});
