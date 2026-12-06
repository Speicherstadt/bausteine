/*
 * Selectable text over a page image, for the browser and without a framework: plain DOM that React and Solid apps
 * mount alike. The words lie invisibly over their place in the image, so selecting, copying, searching in the page and
 * screen readers work as with real text, and a click can be traced back to its word.
 *
 * Everything is sized in container units of the layer, so it follows the image through zoom and CSS rotation without
 * being built again. The technique (transparent text, stretched to the width of the original) is the text layer of
 * pdf.js; here the positions come from the server, the PDF itself never reaches the browser.
 */
import type { Line, PageSize, PageText, Word } from "./types.ts";

export type { Line, LineRotation, PageSize, PageText, Word } from "./types.ts";

/** Classes for the app's stylesheet, for example `.pdf-text-layer ::selection` */
export const TEXT_LAYER_CLASS = "pdf-text-layer";
export const TEXT_LINE_CLASS = "pdf-text-line";
export const TEXT_WORD_CLASS = "pdf-text-word";

export interface TextLayerOptions {
  /** Width of a text at font size 1; default measures with a canvas in the generic sans-serif face */
  measure?: (text: string) => number;
  /** Default `globalThis.document` */
  document?: Pick<Document, "createElement">;
}

export interface TextLayer {
  /** Append to the element that holds the page image; it must be positioned and have the proportions of the page */
  element: HTMLElement;
  /** The word under an event target inside the layer, for example `wordAt(event.target)` in a click listener */
  wordAt: (target: unknown) => Word | null;
}

/** Where a word sits in its line: both as fractions of the length of the line */
export interface WordCell {
  word: Word;
  /** Word and the gap up to the next word; the cells of a line add up to its length */
  length: number;
  /** Horizontal stretch that makes the text exactly as long as the cell */
  stretch: number;
  /** The word, followed by a space unless it is the last of its line */
  text: string;
}

export interface LineLayout {
  /** Box of the line on the page, as fractions of page width and height */
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: Line["rotation"];
  cells: WordCell[];
}

const vertical = (rotation: Line["rotation"]): boolean => rotation === 90 || rotation === 270;

/** Distance of a word from the start of its line, in reading direction */
function along(word: Word, box: Word, rotation: Line["rotation"]): number {
  if (rotation === 0) return word.x - box.x;
  if (rotation === 180) return box.x + box.width - (word.x + word.width);
  if (rotation === 90) return word.y - box.y;
  return box.y + box.height - (word.y + word.height);
}

/**
 * Lays out one line. The font size is the thickness of the line, so a text of natural width `measure(text) × thickness`
 * has to be stretched by `cell / natural`; both grow with the zoom alike, the factor holds at every size.
 */
export function layoutLine(line: Line, page: PageSize, measure: (text: string) => number): LineLayout | null {
  const [first] = line.words;
  if (!first) return null;
  const left = Math.min(...line.words.map((w) => w.x));
  const top = Math.min(...line.words.map((w) => w.y));
  const box = {
    text: "",
    x: left,
    y: top,
    width: Math.max(...line.words.map((w) => w.x + w.width)) - left,
    height: Math.max(...line.words.map((w) => w.y + w.height)) - top,
  };
  const length = vertical(line.rotation) ? box.height : box.width;
  const thickness = vertical(line.rotation) ? box.width : box.height;
  if (!(length > 0 && thickness > 0)) return null;
  const cells = line.words.map((word, index): WordCell => {
    const next = line.words[index + 1];
    const own = vertical(line.rotation) ? word.height : word.width;
    // Up to the start of the next word; words out of order keep their own length
    const reach = next ? along(next, box, line.rotation) - along(word, box, line.rotation) : own;
    const cell = reach > 0 ? reach : own;
    const text = next ? `${word.text} ` : word.text;
    const natural = measure(text) * thickness;
    return { word, length: cell / length, stretch: natural > 0 ? cell / natural : 1, text };
  });
  return { x: box.x / page.width, y: box.y / page.height, width: box.width / page.width, height: box.height / page.height, rotation: line.rotation, cells };
}

/**
 * Whether `next` goes on in the row of `line`: same direction, same height, further along. That is how the cells of a
 * table row arrive, each as a line of its own.
 */
export function sameRow(line: LineLayout, next: LineLayout): boolean {
  if (line.rotation !== next.rotation) return false;
  const turned = vertical(line.rotation);
  const centre = (l: LineLayout): number => (turned ? l.x + l.width / 2 : l.y + l.height / 2);
  const thickness = (l: LineLayout): number => (turned ? l.width : l.height);
  if (Math.abs(centre(line) - centre(next)) > Math.min(thickness(line), thickness(next)) / 2) return false;
  // Start and end in reading direction; a line that stands on its head or reads upwards counts from the far edge
  const backwards = line.rotation === 180 || line.rotation === 270;
  const from = (l: LineLayout): number => (turned ? l.y : l.x);
  const to = (l: LineLayout): number => (turned ? l.y + l.height : l.x + l.width);
  return backwards ? to(next) <= from(line) : from(next) >= to(line);
}

let canvasMeasure: ((text: string) => number) | undefined;

/** Any face does: the stretch corrects the width, and the glyphs are never seen */
function measureWithCanvas(): (text: string) => number {
  if (canvasMeasure) return canvasMeasure;
  const context = globalThis.document.createElement("canvas").getContext("2d");
  if (context) context.font = "100px sans-serif";
  canvasMeasure = (text) => (context ? context.measureText(text).width / 100 : 0);
  return canvasMeasure;
}

type Styles = ReadonlyArray<readonly [property: string, value: string]>;

/**
 * One property at a time through the style object. Not a `style` attribute: a Content Security Policy without
 * 'unsafe-inline' in style-src blocks it. Not `cssText` either: it parses a declaration block, which the same directive
 * ties to 'unsafe-eval' (CSP Level 3, 6.1.13 style-src: https://www.w3.org/TR/CSP3/#directive-style-src; browsers do
 * not enforce that part yet).
 */
function setStyles(element: HTMLElement, styles: Styles): void {
  for (const [property, value] of styles) element.style.setProperty(property, value);
}

/*
 * `font` resets what the page around would hand down (weight, style, variant, size), the properties after it what the
 * shorthand leaves: each of them would change the width the stretch was computed for.
 */
const LAYER_STYLE: Styles = [
  ["position", "absolute"],
  ["inset", "0"],
  ["overflow", "hidden"],
  ["container-type", "size"],
  ["color", "transparent"],
  // Forced colours (high contrast) would paint the text over the image
  ["forced-color-adjust", "none"],
  ["font", "400 16px/1 sans-serif"],
  ["letter-spacing", "normal"],
  ["word-spacing", "normal"],
  ["text-transform", "none"],
  ["text-indent", "0"],
  ["text-align", "left"],
  ["user-select", "text"],
  ["cursor", "text"],
];

/** Percent of the layer's width (cqw) or height (cqh) */
const unit = (fraction: number, of: "cqw" | "cqh"): string => `${Math.round(fraction * 100_000) / 1000}${of}`;

function lineStyle(layout: LineLayout): Styles {
  const turned = vertical(layout.rotation);
  // A turned line is laid out lying and rotated around its centre into the box
  const length = turned ? unit(layout.height, "cqh") : unit(layout.width, "cqw");
  const thickness = turned ? unit(layout.width, "cqw") : unit(layout.height, "cqh");
  const centreX = unit(layout.x + layout.width / 2, "cqw");
  const centreY = unit(layout.y + layout.height / 2, "cqh");
  return [
    ["position", "absolute"],
    ["display", "block"],
    ["white-space", "pre"],
    ["left", `calc(${centreX} - ${length} / 2)`],
    ["top", `calc(${centreY} - ${thickness} / 2)`],
    ["width", length],
    ["height", thickness],
    ["font-size", thickness],
    // Only the three quarter turns by value: nothing else from the data may reach the style
    ...(layout.rotation === 90 || layout.rotation === 180 || layout.rotation === 270 ? ([["transform", `rotate(${layout.rotation}deg)`]] as const) : []),
  ];
}

/**
 * Builds the layer for one page. Text from the PDF is set as text only, never as markup; the styles go through
 * setStyles. The layer is not attached: the app appends `element` to its page box and removes it with the page.
 *
 * A copy reads like the page: a line ends with a line break, and with a space when the next line goes on in the same
 * row. Positioned blocks alone give neither.
 */
export function createTextLayer(page: PageText, options: TextLayerOptions = {}): TextLayer {
  const doc = options.document ?? globalThis.document;
  const measure = options.measure ?? measureWithCanvas();
  const words = new WeakMap<object, Word>();
  const layer = doc.createElement("div");
  layer.className = TEXT_LAYER_CLASS;
  setStyles(layer, LAYER_STYLE);
  const layouts = page.lines.map((line) => layoutLine(line, page, measure)).filter((layout) => layout !== null);
  layouts.forEach((layout, index) => {
    const row = doc.createElement("span");
    row.className = TEXT_LINE_CLASS;
    setStyles(row, lineStyle(layout));
    for (const cell of layout.cells) {
      const box = doc.createElement("span");
      box.className = TEXT_WORD_CLASS;
      setStyles(box, [
        ["display", "inline-block"],
        ["width", `${Math.round(cell.length * 100_000) / 1000}%`],
        ["height", "100%"],
        ["vertical-align", "top"],
      ]);
      const text = doc.createElement("span");
      setStyles(text, [
        ["display", "inline-block"],
        ["transform-origin", "0 50%"],
        ["transform", `scaleX(${Math.round(cell.stretch * 10_000) / 10_000})`],
      ]);
      text.textContent = cell.text;
      box.append(text);
      row.append(box);
      words.set(box, cell.word);
      words.set(text, cell.word);
    }
    const next = layouts[index + 1];
    if (next && sameRow(layout, next)) {
      const gap = doc.createElement("span");
      gap.textContent = " ";
      row.append(gap);
    } else {
      row.append(doc.createElement("br"));
    }
    layer.append(row);
  });
  return {
    element: layer,
    wordAt: (target) => (typeof target === "object" && target !== null ? (words.get(target) ?? null) : null),
  };
}
