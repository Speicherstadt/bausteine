import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTextLayer, layoutLine, sameRow, TEXT_LAYER_CLASS, TEXT_LINE_CLASS, TEXT_WORD_CLASS } from "./text-layer.ts";
import type { Line, PageText, Word } from "./types.ts";

const PAGE = { width: 600, height: 800 };
/** Every character half as wide as the font is high */
const measure = (text: string): number => text.length * 0.5;
const word = (text: string, x: number, y: number, width: number, height: number): Word => ({ text, x, y, width, height });

/** Just enough of the DOM to see what the layer builds: the tests run without a browser */
interface FakeElement {
  tag: string;
  className: string;
  /** What setProperty was called with */
  styles: Record<string, string>;
  style: { setProperty: (property: string, value: string) => void };
  textContent: string;
  children: FakeElement[];
  /** A style attribute would be blocked by a strict Content Security Policy */
  setAttribute: (name: string) => never;
  append: (child: FakeElement) => void;
}

function fakeDocument() {
  const created: FakeElement[] = [];
  const createElement = (tag: string): FakeElement => {
    const styles: Record<string, string> = {};
    const element: FakeElement = {
      tag,
      className: "",
      styles,
      // Nothing but setProperty: an assignment to cssText would go unnoticed here, the test on the source catches it
      style: {
        setProperty: (property, value) => {
          styles[property] = value;
        },
      },
      textContent: "",
      children: [],
      setAttribute: (name) => {
        throw new Error(`unexpected attribute ${name}`);
      },
      append: (child) => {
        element.children.push(child);
      },
    };
    created.push(element);
    return element;
  };
  return { created, document: { createElement } as unknown as Pick<Document, "createElement"> };
}

function build(page: PageText) {
  const dom = fakeDocument();
  const layer = createTextLayer(page, { measure, document: dom.document });
  return { layer, root: layer.element as unknown as FakeElement, created: dom.created };
}

describe("layoutLine", () => {
  const line: Line = { rotation: 0, words: [word("Summe", 60, 100, 30, 10), word("119,00", 96, 100, 36, 10), word("EUR", 150, 101, 18, 9)] };

  it("places the line as fractions of the page", () => {
    expect(layoutLine(line, PAGE, measure)).toMatchObject({ x: 0.1, y: 0.125, width: 0.18, height: 0.0125, rotation: 0 });
  });

  it("gives each word the room up to the next one, so the cells fill the line", () => {
    const cells = layoutLine(line, PAGE, measure)?.cells ?? [];
    expect(cells.map((cell) => cell.text)).toEqual(["Summe ", "119,00 ", "EUR"]);
    // Line of 108 pt: 36 to the second word, 54 to the third, 18 for the last
    expect(cells.map((cell) => cell.length)).toEqual([36 / 108, 54 / 108, 18 / 108]);
    expect(cells.reduce((sum, cell) => sum + cell.length, 0)).toBeCloseTo(1, 10);
  });

  it("stretches the text to its cell: the natural width is the measure times the height of the line", () => {
    const cells = layoutLine(line, PAGE, measure)?.cells ?? [];
    // "Summe " measures 3 font sizes, the line is 10 pt high: 30 pt natural for 36 pt of room
    expect(cells[0]?.stretch).toBeCloseTo(36 / 30, 10);
    expect(cells[1]?.stretch).toBeCloseTo(54 / 35, 10);
    expect(cells[2]?.stretch).toBeCloseTo(18 / 15, 10);
  });

  it("lays a line that reads downwards along the height of its box", () => {
    const down: Line = { rotation: 90, words: [word("Rechnung", 500, 50, 12, 48), word("Nr.", 500, 104, 12, 18)] };
    const layout = layoutLine(down, PAGE, measure);
    expect(layout).toMatchObject({ x: 500 / 600, y: 50 / 800, width: 12 / 600, height: 72 / 800, rotation: 90 });
    expect(layout?.cells.map((cell) => cell.length)).toEqual([54 / 72, 18 / 72]);
    // "Rechnung " measures 4.5 font sizes, the line is 12 pt thick
    expect(layout?.cells[0]?.stretch).toBeCloseTo(54 / 54, 10);
  });

  it("counts from the right edge for a line that stands on its head, from the bottom for one that reads upwards", () => {
    const flipped: Line = { rotation: 180, words: [word("ab", 80, 10, 20, 10), word("cd", 50, 10, 20, 10)] };
    expect(layoutLine(flipped, PAGE, measure)?.cells.map((cell) => cell.length)).toEqual([30 / 50, 20 / 50]);
    const up: Line = { rotation: 270, words: [word("ab", 10, 80, 10, 20), word("cd", 10, 50, 10, 20)] };
    expect(layoutLine(up, PAGE, measure)?.cells.map((cell) => cell.length)).toEqual([30 / 50, 20 / 50]);
  });

  it("gives a word that starts before its predecessor its own width", () => {
    const tangled: Line = { rotation: 0, words: [word("b", 100, 10, 10, 10), word("a", 60, 10, 10, 10)] };
    expect(layoutLine(tangled, PAGE, measure)?.cells.map((cell) => cell.length)).toEqual([10 / 50, 10 / 50]);
  });

  it("skips a line without words or without size", () => {
    expect(layoutLine({ rotation: 0, words: [] }, PAGE, measure)).toBeNull();
    expect(layoutLine({ rotation: 0, words: [word("x", 10, 10, 0, 10)] }, PAGE, measure)).toBeNull();
    expect(layoutLine({ rotation: 0, words: [word("x", 10, 10, 10, 0)] }, PAGE, measure)).toBeNull();
  });

  it("leaves a text unstretched that has no width to measure", () => {
    expect(layoutLine({ rotation: 0, words: [word("x", 10, 10, 10, 10)] }, PAGE, () => 0)?.cells[0]?.stretch).toBe(1);
  });
});

describe("sameRow", () => {
  const layout = (rotation: Line["rotation"], x: number, y: number, width: number, height: number) => ({ rotation, x, y, width, height, cells: [] });

  it("joins a line that starts behind the end of the one before, on the same height", () => {
    expect(sameRow(layout(0, 0.1, 0.5, 0.2, 0.02), layout(0, 0.4, 0.501, 0.1, 0.02))).toBe(true);
  });

  it("keeps lines apart that stand below each other, overlap or turn another way", () => {
    const line = layout(0, 0.1, 0.5, 0.2, 0.02);
    expect(sameRow(line, layout(0, 0.4, 0.53, 0.1, 0.02))).toBe(false);
    expect(sameRow(line, layout(0, 0.2, 0.5, 0.2, 0.02))).toBe(false);
    expect(sameRow(line, layout(0, 0.0, 0.5, 0.05, 0.02))).toBe(false);
    expect(sameRow(line, layout(180, 0.4, 0.5, 0.1, 0.02))).toBe(false);
  });

  it("follows the reading direction of turned lines", () => {
    // Downwards: the next line lies below in the same column
    expect(sameRow(layout(90, 0.8, 0.1, 0.02, 0.2), layout(90, 0.8, 0.4, 0.02, 0.1))).toBe(true);
    expect(sameRow(layout(90, 0.8, 0.4, 0.02, 0.1), layout(90, 0.8, 0.1, 0.02, 0.2))).toBe(false);
    // Upwards and on its head: the next line lies above, or to the left
    expect(sameRow(layout(270, 0.8, 0.4, 0.02, 0.1), layout(270, 0.8, 0.1, 0.02, 0.2))).toBe(true);
    expect(sameRow(layout(180, 0.5, 0.5, 0.2, 0.02), layout(180, 0.1, 0.5, 0.3, 0.02))).toBe(true);
    expect(sameRow(layout(180, 0.1, 0.5, 0.3, 0.02), layout(180, 0.5, 0.5, 0.2, 0.02))).toBe(false);
  });
});

describe("createTextLayer", () => {
  const page: PageText = {
    ...PAGE,
    truncated: false,
    lines: [
      { rotation: 0, words: [word("Summe", 60, 100, 30, 10), word("119,00", 96, 100, 36, 10)] },
      { rotation: 90, words: [word("Rand", 580, 40, 10, 40)] },
      { rotation: 0, words: [] },
    ],
  };

  it("builds one block per line and one cell per word, sized in units of the layer", () => {
    const { root } = build(page);
    expect(root).toMatchObject({ tag: "div", className: TEXT_LAYER_CLASS });
    // Windows high contrast would otherwise paint the words over the image
    expect(root.styles).toMatchObject({ "container-type": "size", color: "transparent", "forced-color-adjust": "none" });
    expect(root.children.map((line) => [line.tag, line.className])).toEqual([
      ["span", TEXT_LINE_CLASS],
      ["span", TEXT_LINE_CLASS],
    ]);
    const [first, second] = root.children;
    // Line 60 to 132 pt of 600 wide, 100 to 110 pt of 800 high: centre at 16 % and 13.125 %
    expect(first?.styles).toMatchObject({ left: "calc(16cqw - 12cqw / 2)", top: "calc(13.125cqh - 1.25cqh / 2)" });
    expect(first?.styles).toMatchObject({ width: "12cqw", height: "1.25cqh", "font-size": "1.25cqh" });
    expect(first?.styles.transform).toBeUndefined();
    expect(first?.children.map((cell) => [cell.tag, cell.className])).toEqual([
      ["span", TEXT_WORD_CLASS],
      ["span", TEXT_WORD_CLASS],
      ["br", ""],
    ]);
    expect(first?.children[0]?.styles.width).toBe("50%");
    // A turned line lies along the height of the page and is rotated around its centre
    expect(second?.styles).toMatchObject({ width: "5cqh", height: "1.667cqw", "font-size": "1.667cqw", transform: "rotate(90deg)" });
  });

  it("separates the words with a space and stretches each to its cell", () => {
    const { root } = build(page);
    const texts = root.children.map((line) => line.children.filter((cell) => cell.className === TEXT_WORD_CLASS).map((cell) => cell.children[0]?.textContent));
    expect(texts).toEqual([["Summe ", "119,00"], ["Rand"]]);
    expect(root.children[0]?.children[0]?.children[0]?.styles.transform).toBe("scaleX(1.2)");
  });

  it("ends a line with a line break and joins the cells of a row with a space, so copied text reads like the page", () => {
    const table: PageText = {
      ...PAGE,
      truncated: false,
      lines: [
        { rotation: 0, words: [word("Pos.", 60, 100, 20, 10)] },
        { rotation: 0, words: [word("Bezeichnung", 100, 100.5, 60, 10)] },
        { rotation: 0, words: [word("Managed", 100, 120, 40, 10), word("Server", 144, 120, 30, 10)] },
      ],
    };
    const { root, layer } = build(table);
    /** What a browser copies: the text of every element, a line break for `br` */
    const copied = (element: FakeElement): string => (element.tag === "br" ? "\n" : element.textContent + element.children.map(copied).join(""));
    expect(copied(root)).toBe("Pos. Bezeichnung\nManaged Server\n");
    // The joining space belongs to no word
    expect(layer.wordAt(root.children[0]?.children.at(-1))).toBeNull();
  });

  it("finds the word under an event target, on the cell and on the text inside it", () => {
    const { layer, root } = build(page);
    const cell = root.children[0]?.children[1];
    expect(layer.wordAt(cell)).toBe(page.lines[0]?.words[1]);
    expect(layer.wordAt(cell?.children[0])).toBe(page.lines[0]?.words[1]);
    expect(layer.wordAt(root)).toBeNull();
    expect(layer.wordAt(root.children[0])).toBeNull();
    expect(layer.wordAt(null)).toBeNull();
    expect(layer.wordAt("Summe")).toBeNull();
  });

  it("Angriff: markup in the text of the PDF is set as text, never parsed", () => {
    const hostile = '<img src=x onerror="alert(1)">';
    const { root, created } = build({ ...PAGE, truncated: false, lines: [{ rotation: 0, words: [word(hostile, 10, 10, 100, 10)] }] });
    expect(root.children[0]?.children[0]?.children[0]?.textContent).toBe(hostile);
    expect([...new Set(created.map((element) => element.tag))]).toEqual(["div", "span", "br"]);
    for (const element of created) expect(Object.values(element.styles).join(" ")).not.toContain("alert");
    expect(readFileSync(new URL("./text-layer.ts", import.meta.url), "utf8")).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  });

  it("sets every style as a single property: no style attribute and no declaration block, which a Content Security Policy can block", () => {
    // The fake element throws on setAttribute and knows nothing but setProperty
    const { root } = build(page);
    expect(root.children[0]?.children[0]?.styles.display).toBe("inline-block");
    // Without the comments, which name both
    const code = readFileSync(new URL("./text-layer.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");
    expect(code).not.toMatch(/setAttribute|cssText/);
  });

  it("Angriff: a rotation that is no quarter turn does not reach the styles", () => {
    const rotation = "0deg);background:url(//example.org/" as unknown as 0;
    const { root } = build({ ...PAGE, truncated: false, lines: [{ rotation, words: [word("x", 10, 10, 10, 10)] }] });
    expect(Object.values(root.children[0]?.styles ?? {}).join(" ")).not.toMatch(/rotate|url|example/);
  });

  it("Angriff: sizes from the PDF that are no numbers do not reach the styles", () => {
    const broken = { ...PAGE, truncated: false, lines: [{ rotation: 0 as const, words: [word("x", Number.NaN, 10, 10, 10)] }] };
    expect(build(broken).root.children).toEqual([]);
  });
});

/*
 * @speicherstadt/pdf/text-layer runs in the browser: text-layer.ts and every relative import it reaches must avoid Node
 * built-ins, Buffer and the reader with its worker.
 */
describe("text-layer.ts without Node built-ins", () => {
  const IMPORT = /^\s*(?:import|export)\b[^;]*?from\s+"([^"]+)"/gm;

  function importChain(file: string, seen = new Set<string>()): { files: string[]; external: string[] } {
    seen.add(file);
    const external: string[] = [];
    for (const [, specifier] of readFileSync(new URL(file, import.meta.url), "utf8").matchAll(IMPORT)) {
      if (!specifier) continue;
      if (!specifier.startsWith("./")) external.push(specifier);
      else if (!seen.has(specifier)) external.push(...importChain(specifier, seen).external);
    }
    return { files: [...seen], external };
  }

  it("reaches only the shared types and nothing from outside", () => {
    const { files, external } = importChain("./text-layer.ts");
    expect(files).toEqual(["./text-layer.ts", "./types.ts"]);
    expect(external).toEqual([]);
    for (const file of files) expect(readFileSync(new URL(file, import.meta.url), "utf8"), file).not.toMatch(/\bBuffer\b|\bprocess\./);
  });
});
