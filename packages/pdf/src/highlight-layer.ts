/*
 * Marks over a page image, for the browser and without a framework: the places a search found, or a value the app
 * points at. Each mark is a box per line, placed in percent of the page, so it follows the image through zoom and CSS
 * rotation like the text layer. The layer lets clicks through to the text layer below it.
 */
import { create, percent, setStyles } from "./dom.ts";
import type { Box, PageSize } from "./types.ts";

export type { Box, PageSize } from "./types.ts";

/** Classes for the app's stylesheet; the colours come from `--pdf-highlight` and `--pdf-highlight-current` */
export const HIGHLIGHT_LAYER_CLASS = "pdf-highlight-layer";
export const HIGHLIGHT_CLASS = "pdf-highlight";
export const HIGHLIGHT_CURRENT_CLASS = "pdf-highlight-current";

export interface Highlight {
  /** In points from the top-left corner of the page, like the words and the hits of a search */
  boxes: Box[];
  /** The one the view stands on, for example the current hit: drawn stronger */
  current?: boolean;
}

export interface HighlightLayer {
  /** Append to the element that holds the page image, after the text layer */
  element: HTMLElement;
  /** Replaces the marks */
  set: (highlights: Highlight[]) => void;
  /** The element of the current mark, to scroll it into view; null without one */
  current: () => HTMLElement | null;
}

export interface HighlightLayerOptions {
  /** Default `globalThis.document` */
  document?: Pick<Document, "createElement">;
}

const LAYER_STYLE = [
  ["position", "absolute"],
  ["inset", "0"],
  ["overflow", "hidden"],
  ["pointer-events", "none"],
] as const;

/**
 * Only finite numbers reach the style, cut to the page: a box from elsewhere can neither inject a declaration nor
 * reach outside the page. A box without area is left out.
 */
export function boxStyle(box: Box, page: PageSize) {
  const fraction = (value: number, of: number) => (Number.isFinite(value) && of > 0 ? Math.min(Math.max(value / of, 0), 1) : 0);
  const left = fraction(box.x, page.width);
  const top = fraction(box.y, page.height);
  const right = fraction(box.x + box.width, page.width);
  const bottom = fraction(box.y + box.height, page.height);
  if (!(right > left && bottom > top)) return null;
  return [
    ["position", "absolute"],
    ["left", percent(left)],
    ["top", percent(top)],
    ["width", percent(right - left)],
    ["height", percent(bottom - top)],
  ] as const;
}

export function createHighlightLayer(page: PageSize, highlights: Highlight[] = [], options: HighlightLayerOptions = {}): HighlightLayer {
  const doc = options.document ?? globalThis.document;
  const layer = create(doc, "div", HIGHLIGHT_LAYER_CLASS);
  setStyles(layer, LAYER_STYLE);
  let current: HTMLElement | null = null;
  const set = (next: Highlight[]) => {
    layer.replaceChildren();
    current = null;
    for (const highlight of next) {
      for (const box of highlight.boxes) {
        const styles = boxStyle(box, page);
        if (!styles) continue;
        const mark = create(doc, "div", highlight.current ? `${HIGHLIGHT_CLASS} ${HIGHLIGHT_CURRENT_CLASS}` : HIGHLIGHT_CLASS);
        setStyles(mark, styles);
        layer.append(mark);
        if (highlight.current && !current) current = mark;
      }
    }
  };
  set(highlights);
  return { element: layer, set, current: () => current };
}
