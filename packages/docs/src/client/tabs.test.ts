import { expect, test } from "vitest";
import { nextTab } from "./tab-keys.ts";

// https://www.w3.org/WAI/ARIA/apg/patterns/tabs/: Pfeile laufen rundum, Pos1 und Ende
test("die Tasten einer Tab-Leiste", () => {
  expect(nextTab("ArrowRight", 0, 3)).toBe(1);
  expect(nextTab("ArrowRight", 2, 3)).toBe(0);
  expect(nextTab("ArrowLeft", 0, 3)).toBe(2);
  expect(nextTab("Home", 2, 3)).toBe(0);
  expect(nextTab("End", 0, 3)).toBe(2);
  expect(nextTab("a", 0, 3)).toBeUndefined();
});
