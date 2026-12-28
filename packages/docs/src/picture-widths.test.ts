import { expect, test } from "vitest";
import { sizesFor, widthsFor } from "./picture-widths.ts";

test("ein Handybild lädt schmal", () => {
  const phone = { width: 780, height: 1688 };
  expect(sizesFor(phone, true)).toBe("(min-width: 30rem) 21.2rem, 90vw");
  expect(widthsFor(phone)).toEqual([390, 780]);
});

test("ein langer Desktop-Screenshot lädt in voller Breite, auch wenn er höher als breit ist", () => {
  const desktop = { width: 1440, height: 1608 };
  expect(sizesFor(desktop, true)).toBe("(min-width: 60em) 90rem, 100vw");
  expect(sizesFor(desktop, false)).toBe("(min-width: 60em) 50rem, 100vw");
  expect(widthsFor(desktop)).toEqual([720, 1080, 1440]);
});

test("keine Fassung ist breiter als das Original", () => {
  expect(widthsFor({ width: 900, height: 600 })).toEqual([720, 900]);
});
