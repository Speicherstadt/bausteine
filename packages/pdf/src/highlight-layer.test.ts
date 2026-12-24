// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";
import { boxStyle, createHighlightLayer, HIGHLIGHT_CLASS, HIGHLIGHT_CURRENT_CLASS, HIGHLIGHT_LAYER_CLASS } from "./highlight-layer.ts";

const PAGE = { width: 600, height: 800 };
const marks = (element: HTMLElement) => Array.from(element.children) as HTMLElement[];

describe("createHighlightLayer", () => {
  it("places a box per line in percent of the page, and lets clicks through", () => {
    const layer = createHighlightLayer(PAGE, [
      {
        boxes: [
          { x: 60, y: 80, width: 300, height: 20 },
          { x: 0, y: 100, width: 120, height: 20 },
        ],
      },
    ]);
    expect(layer.element.className).toBe(HIGHLIGHT_LAYER_CLASS);
    expect(layer.element.style.getPropertyValue("pointer-events")).toBe("none");
    const [first, second] = marks(layer.element);
    expect(marks(layer.element)).toHaveLength(2);
    expect(first?.className).toBe(HIGHLIGHT_CLASS);
    expect([first?.style.left, first?.style.top, first?.style.width, first?.style.height]).toEqual(["10%", "10%", "50%", "2.5%"]);
    expect([second?.style.left, second?.style.top]).toEqual(["0%", "12.5%"]);
    expect(layer.current()).toBeNull();
  });

  it("marks the current one and replaces all marks on set", () => {
    const layer = createHighlightLayer(PAGE, [{ boxes: [{ x: 60, y: 80, width: 300, height: 20 }] }]);
    layer.set([{ boxes: [{ x: 0, y: 0, width: 60, height: 8 }] }, { boxes: [{ x: 0, y: 400, width: 60, height: 8 }], current: true }]);
    expect(marks(layer.element).map((m) => m.className)).toEqual([HIGHLIGHT_CLASS, `${HIGHLIGHT_CLASS} ${HIGHLIGHT_CURRENT_CLASS}`]);
    expect(layer.current()?.style.top).toBe("50%");
    layer.set([]);
    expect(marks(layer.element)).toEqual([]);
    expect(layer.current()).toBeNull();
  });
});

describe("boxStyle", () => {
  it("cuts a box to the page and leaves out one without area", () => {
    expect(boxStyle({ x: -60, y: 760, width: 120, height: 80 }, PAGE)).toEqual([
      ["position", "absolute"],
      ["left", "0%"],
      ["top", "95%"],
      ["width", "10%"],
      ["height", "5%"],
    ]);
    expect(boxStyle({ x: 10, y: 10, width: 0, height: 10 }, PAGE)).toBeNull();
    expect(boxStyle({ x: 700, y: 10, width: 50, height: 10 }, PAGE)).toBeNull();
  });

  it("Angriff: a box with values that are not numbers reaches no style", () => {
    const evil = { x: "1px; background: url(https://evil.example/)" as unknown as number, y: Number.NaN, width: Number.POSITIVE_INFINITY, height: 10 };
    expect(boxStyle(evil, PAGE)).toBeNull();
    const layer = createHighlightLayer(PAGE, [{ boxes: [evil] }]);
    expect(marks(layer.element)).toEqual([]);
  });

  it("is 0 % for a page without size instead of dividing by 0", () => {
    expect(boxStyle({ x: 10, y: 10, width: 10, height: 10 }, { width: 0, height: 0 })).toBeNull();
  });
});
