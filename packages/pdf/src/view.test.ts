import { describe, expect, it } from "vitest";
import {
  currentPage,
  displayAspectRatio,
  imageDisplayWidth,
  isSideways,
  nextZoom,
  offeredWidth,
  rotateClockwise,
  scrollAnchor,
  scrollToAnchor,
} from "./view.ts";

const A4 = { width: 595, height: 842 };

describe("nextZoom", () => {
  it("goes one step up and down from 100 %", () => {
    expect(nextZoom(1, 1)).toBe(1.25);
    expect(nextZoom(1, -1)).toBe(0.75);
  });

  it("stays at the ends of the steps", () => {
    expect(nextZoom(4, 1)).toBe(4);
    expect(nextZoom(0.5, -1)).toBe(0.5);
  });

  it("goes to the neighbouring step from a zoom between steps", () => {
    expect(nextZoom(1.1, 1)).toBe(1.25);
    expect(nextZoom(1.1, -1)).toBe(1);
  });

  it("treats a zoom that is a step but for rounding as that step", () => {
    expect(nextZoom(1.2499999, 1)).toBe(1.5);
    expect(nextZoom(1.2500001, -1)).toBe(1);
  });

  it("takes the app's own steps", () => {
    expect(nextZoom(1, 1, [1, 2])).toBe(2);
    expect(nextZoom(2, 1, [1, 2])).toBe(2);
  });
});

describe("rotation", () => {
  it("turns a quarter clockwise and comes back after four", () => {
    const turns = [0, 90, 180, 270] as const;
    expect(turns.map(rotateClockwise)).toEqual([90, 180, 270, 0]);
    expect(rotateClockwise(rotateClockwise(rotateClockwise(rotateClockwise(90))))).toBe(90);
  });

  it("lies on its side at 90 and 270 degrees", () => {
    expect([0, 90, 180, 270].map((r) => isSideways(r as 0 | 90 | 180 | 270))).toEqual([false, true, false, true]);
  });

  it("swaps the proportions of a page on its side", () => {
    expect(displayAspectRatio(A4, 0)).toBeCloseTo(0.7067, 4);
    expect(displayAspectRatio(A4, 180)).toBeCloseTo(0.7067, 4);
    expect(displayAspectRatio(A4, 90)).toBeCloseTo(1.4151, 4);
  });
});

describe("imageDisplayWidth", () => {
  it("is the upright width for an upright page", () => {
    expect(imageDisplayWidth(800, A4, 0)).toBe(800);
    expect(imageDisplayWidth(800, A4, 180)).toBe(800);
  });

  it("is the height on screen for a page on its side", () => {
    // A4 on its side, 800 px wide on screen, is 800 × 595 / 842 = 565.3 px high; its image, turned, is that wide
    expect(imageDisplayWidth(800, A4, 90)).toBe(565);
    // A4 landscape on its side: 800 × 842 / 595 = 1132.1
    expect(imageDisplayWidth(800, { width: 842, height: 595 }, 270)).toBe(1132);
  });

  it("Angriff: a page without height stays at the upright width instead of dividing by zero", () => {
    expect(imageDisplayWidth(800, { width: 595, height: 0 }, 90)).toBe(800);
  });

  it("is at least one pixel", () => {
    expect(imageDisplayWidth(0, A4, 0)).toBe(1);
    expect(imageDisplayWidth(800, { width: 1, height: 1_000_000 }, 90)).toBe(1);
  });
});

describe("offeredWidth", () => {
  const widths = [1000, 600, 2400, 1600];

  it("takes the smallest width that is large enough, in any order", () => {
    expect(offeredWidth(widths, 601)).toBe(1000);
    expect(offeredWidth(widths, 600)).toBe(600);
    expect(offeredWidth(widths, 1)).toBe(600);
  });

  it("takes the largest when none is large enough", () => {
    expect(offeredWidth(widths, 5000)).toBe(2400);
  });

  it("refuses an empty list", () => {
    expect(() => offeredWidth([], 600)).toThrow(RangeError);
  });
});

describe("currentPage", () => {
  // Three pages of 1000 px with 28 px between them, viewed through 600 px
  const tops = [0, 1028, 2056];

  it("is the first page at the top", () => {
    expect(currentPage(tops, 0, 600)).toBe(1);
  });

  it("is the page whose top has passed the middle of the view", () => {
    expect(currentPage(tops, 727, 600)).toBe(1); // middle at 1027
    expect(currentPage(tops, 728, 600)).toBe(2); // middle at 1028
    expect(currentPage(tops, 5000, 600)).toBe(3);
  });

  it("is 1 without pages", () => {
    expect(currentPage([], 0, 600)).toBe(1);
  });
});

describe("scrollAnchor and scrollToAnchor", () => {
  const box = { scrollLeft: 0, scrollTop: 1500, scrollWidth: 800, scrollHeight: 6000, clientWidth: 800, clientHeight: 1000 };

  it("keeps the middle of the view in place when the content doubles", () => {
    const anchor = scrollAnchor(box);
    expect(anchor).toEqual({ x: 0.5, y: 2000 / 6000 });
    // Twice the zoom: the middle at 2000 px is now at 4000 px, so the view starts 500 px above it
    expect(scrollToAnchor(anchor, { scrollWidth: 1600, scrollHeight: 12_000, clientWidth: 800, clientHeight: 1000 })).toEqual({
      scrollLeft: 400,
      scrollTop: 3500,
    });
  });

  it("keeps a view scrolled sideways on the same spot", () => {
    // Twice the zoom, scrolled to the right edge: the visible middle is at 800 + 400 = 1200 of 1600 px.
    // Three times the zoom: that spot is at 1800 of 2400 px, so the view starts 400 px left of it
    const anchor = scrollAnchor({ ...box, scrollLeft: 800, scrollWidth: 1600 });
    expect(anchor.x).toBe(0.75);
    expect(scrollToAnchor(anchor, { scrollWidth: 2400, scrollHeight: 18_000, clientWidth: 800, clientHeight: 1000 }).scrollLeft).toBe(1400);
  });

  it("leaves a view at its top at the top", () => {
    const anchor = scrollAnchor({ ...box, scrollTop: 0 });
    expect(anchor.y).toBeNull();
    expect(scrollToAnchor(anchor, { scrollWidth: 1600, scrollHeight: 12_000, clientWidth: 800, clientHeight: 1000 }).scrollTop).toBeNull();
  });

  it("does not divide by zero in an empty area", () => {
    expect(scrollAnchor({ ...box, scrollWidth: 0, scrollHeight: 0 })).toEqual({ x: 0, y: 0 });
  });
});
