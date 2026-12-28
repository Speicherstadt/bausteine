import { expect, test, vi } from "vitest";
import { keepReadable } from "./diagram-size.ts";

const diagram = (width: number, room: number) => {
  const svg = { viewBox: { baseVal: { width } }, style: { setProperty: vi.fn() } };
  const pre = { querySelector: () => svg, scrollWidth: Math.max(width, room), clientWidth: room, tabIndex: -1, removeAttribute: vi.fn() };
  return { pre: pre as unknown as HTMLElement & { tabIndex: number }, svg };
};

test("die Zeichnung behält ihre eigene Breite als Maß für schmale Bildschirme", () => {
  const { pre, svg } = diagram(1200, 343);
  keepReadable(pre);
  expect(svg.style.setProperty).toHaveBeenCalledWith("--dt-diagram", "1200px");
});

test("was seitlich rollt, ist mit der Tastatur erreichbar", () => {
  const wide = diagram(1200, 343).pre;
  keepReadable(wide);
  expect(wide.tabIndex).toBe(0);
  const small = diagram(200, 343).pre;
  keepReadable(small);
  expect(small.tabIndex).toBe(-1);
});
