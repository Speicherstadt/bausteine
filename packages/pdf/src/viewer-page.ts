/*
 * One page of the viewer: a box in the proportions of the page as it stands turned, and in it the sheet that turns,
 * with the image, the text layer and the marks. Image and text load once the viewer calls `load` or `setNear`, when the page comes
 * near the visible area.
 */
import { create, setStyles } from "./dom.ts";
import { boxStyle, createHighlightLayer, type Highlight } from "./highlight-layer.ts";
import { createTextLayer, type TextLayer } from "./text-layer.ts";
import type { Box, PageSize, PageText, Word } from "./types.ts";
import { displayAspectRatio, imageDisplayWidth, isSideways, offeredWidth, type Rotation } from "./view.ts";
import type { PdfViewerLabels } from "./viewer-labels.ts";

export interface PageSource {
  imageUrl: (page: number, width: number) => string;
  imageWidths: readonly number[];
  text?: (page: number) => Promise<PageText>;
}

export interface PageOptions {
  doc: Pick<Document, "createElement">;
  number: number;
  pages: number;
  size: PageSize;
  labels: PdfViewerLabels;
  source: PageSource;
  /** The retry button goes away with the click: the viewer keeps the focus in its area (WCAG 2.4.3) */
  keepFocus: () => void;
  onError: (error: unknown) => void;
}

export interface ViewerPage {
  number: number;
  size: PageSize;
  element: HTMLElement;
  /** Width of the page standing upright in CSS pixels at the zoom that holds now; null before the area is measured */
  setWidth: (width: number | null) => void;
  setRotation: (rotation: Rotation) => void;
  load: () => void;
  /**
   * Whether the page is near the visible area. Only then does its image follow zoom and width: otherwise a zoom step
   * would load every page of a long document anew, and the visible ones would wait behind them. A page that comes near
   * loads, and takes the width that holds by then.
   */
  setNear: (near: boolean) => void;
  setHighlights: (highlights: Highlight[]) => void;
  wordAt: (target: unknown) => Word | null;
  /** For the app's own things on the page (`pageOverlay`): over text and marks, in the sheet, letting clicks through */
  overlay: HTMLElement;
  /** Scrolls the first box into the middle of `area`, and only `area`; false when none lies on the page */
  reveal: (boxes: Box[], area: HTMLElement) => boolean;
}

/** Until the area is measured: the image as wide as the window */
const FALLBACK_SIZES = "100vw";

function image(options: PageOptions, width: number | null, onFail: () => void): HTMLImageElement {
  const { doc, number, source, labels } = options;
  const img = create(doc, "img", "pdf-viewer-image");
  img.alt = labels.pageImage(number, options.pages);
  img.decoding = "async";
  img.draggable = false;
  img.sizes = width === null ? FALLBACK_SIZES : `${Math.ceil(width)}px`;
  img.srcset = source.imageWidths.map((w) => `${source.imageUrl(number, w)} ${w}w`).join(", ");
  img.src = source.imageUrl(number, offeredWidth(source.imageWidths, 1000));
  img.addEventListener("error", onFail, { once: true });
  return img;
}

/** Scrolls a stand-in at the first box into the middle; turned with the sheet, the browser works out where it stands */
function reveal(doc: Pick<Document, "createElement">, layer: HTMLElement, size: PageSize, boxes: Box[], area: HTMLElement): boolean {
  const styles = boxes.map((box) => boxStyle(box, size)).find((found) => found !== null);
  if (!styles) return false;
  const spot = create(doc, "div", "pdf-viewer-spot");
  setStyles(spot, styles);
  layer.append(spot);
  // Not scrollIntoView: it scrolls every box around the viewer too, the page with a form someone types in included
  const at = spot.getBoundingClientRect();
  const view = area.getBoundingClientRect();
  spot.remove();
  area.scrollTop += at.top + at.height / 2 - (view.top + view.height / 2);
  if (at.left < view.left || at.width > view.width) area.scrollLeft += at.left - view.left;
  else if (at.right > view.right) area.scrollLeft += at.right - view.right;
  return true;
}

/** Over text and marks, letting clicks through to them */
function overlayLayer(doc: Pick<Document, "createElement">): HTMLElement {
  const overlay = create(doc, "div", "pdf-viewer-overlay");
  setStyles(overlay, [
    ["position", "absolute"],
    ["inset", "0"],
    ["pointer-events", "none"],
    // Labels in it are not text of the page: a selection over several pages leaves them out
    ["user-select", "none"],
  ]);
  return overlay;
}

export function createPage(options: PageOptions): ViewerPage {
  const { doc, number, size, labels } = options;
  const element = create(doc, "div", "pdf-viewer-page");
  element.dataset.page = String(number);
  const sheet = create(doc, "div", "pdf-viewer-sheet");
  element.append(sheet);
  const highlights = createHighlightLayer(size, [], { document: doc });
  let rotation: Rotation = 0;
  let width: number | null = null;
  let img: HTMLImageElement | null = null;
  let text: TextLayer | null = null;
  let loaded = false;
  let near = false;
  let broken = false;

  const layout = () => {
    // A broken page shows its message upright
    const turn = broken ? 0 : rotation;
    const upright = size.width / size.height;
    setStyles(element, [["aspect-ratio", String(displayAspectRatio(size, turn))]]);
    setStyles(sheet, [
      ["aspect-ratio", String(upright)],
      // Lying on its side, the sheet is as wide as the box is high
      ["width", isSideways(turn) ? `${upright * 100}%` : "100%"],
      ["transform", `translate(-50%, -50%) rotate(${turn}deg)`],
    ]);
    if (img && near) img.sizes = width === null ? FALLBACK_SIZES : `${Math.ceil(imageDisplayWidth(width, size, turn))}px`;
  };

  const fail = () => {
    broken = true;
    img?.remove();
    img = null;
    const card = create(doc, "div", "pdf-viewer-page-error");
    const retry = create(doc, "button", "pdf-viewer-button pdf-viewer-retry", labels.retry);
    retry.type = "button";
    retry.addEventListener("click", () => {
      options.keepFocus();
      card.remove();
      broken = false;
      showImage();
    });
    card.append(create(doc, "p", "", labels.pageError(number)), retry);
    sheet.append(card);
    layout();
  };

  const showImage = () => {
    img = image(options, width === null ? null : imageDisplayWidth(width, size, rotation), fail);
    sheet.prepend(img);
    layout();
  };

  const loadText = () => {
    options.source
      .text?.(number)
      .then((page) => {
        text = createTextLayer(page, { document: doc });
        // Under the marks, so they show over the transparent text
        sheet.insertBefore(text.element, highlights.element);
      })
      .catch(options.onError);
  };

  function load() {
    if (loaded) return;
    loaded = true;
    showImage();
    loadText();
  }

  const overlay = overlayLayer(doc);
  sheet.append(highlights.element, overlay);
  layout();
  return {
    number,
    size,
    element,
    setWidth: (next) => {
      width = next;
      layout();
    },
    setRotation: (next) => {
      rotation = next;
      layout();
    },
    load,
    setNear: (next) => {
      near = next;
      if (!near) return;
      load();
      layout();
    },
    setHighlights: highlights.set,
    wordAt: (target) => text?.wordAt(target) ?? null,
    overlay,
    reveal: (boxes, area) => reveal(doc, highlights.element, size, boxes, area),
  };
}
