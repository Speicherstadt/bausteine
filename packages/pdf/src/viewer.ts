/*
 * A complete PDF viewer for the browser, without a framework: toolbar, pages as images with selectable text, zoom,
 * rotation, search with marked matches, download and print. The app gives where pages, text and matches come from
 * (usually its own routes around the reader), its labels and its colours; the PDF itself never reaches the browser.
 *
 *   const viewer = createPdfViewer(element, { source, labels, download: { url, filename } });
 *   viewer.destroy(); // when the element goes
 */
import { create } from "./dom.ts";
import { attachZoomGestures } from "./gestures.ts";
import type { PageText, PdfInfo, SearchHit, SearchResult, Word, PageSize } from "./types.ts";
import { fitPageZoom, nextZoom, type Rotation } from "./view.ts";
import { DEFAULT_LABELS } from "./viewer-labels.ts";
import type { PdfViewerLabels } from "./viewer-labels.ts";
import { takeOverlays, A4, centerPage, goToPage, innerSize, load, measure, rotate, setZoom, updatePage, type ViewerState } from "./viewer-layout.ts";
import { paintMarks, print, runSearch, show, showMatch } from "./viewer-marks.ts";
import { createToolbar } from "./viewer-toolbar.ts";

export type { PdfViewerLabels } from "./viewer-labels.ts";
export { DEFAULT_LABELS } from "./viewer-labels.ts";

export interface PdfViewerSource {
  /** Number of pages and the sizes the reader returns (`reader.info`) */
  info: () => Promise<PdfInfo>;
  /** Address of a page image at one of `imageWidths` */
  imageUrl: (page: number, width: number) => string;
  /** The widths in pixels the server offers, for `srcset` */
  imageWidths: readonly number[];
  /** Words with their position (`reader.pageText`); without it the text cannot be selected */
  text?: (page: number) => Promise<PageText>;
  /** Matches in the whole document (`reader.search`); without it the toolbar has no search */
  search?: (query: string) => Promise<SearchResult>;
}

export interface PdfViewerOptions {
  source: PdfViewerSource;
  /** Words of the viewer in the app's language; missing ones are English */
  labels?: Partial<PdfViewerLabels>;
  /**
   * The original file; without it there is no download. `toolbar: false` keeps it off the toolbar, for an app that
   * offers the download elsewhere, and leaves it on the card when the document cannot be shown
   */
  download?: { url: string; filename?: string; toolbar?: boolean };
  /**
   * Pages the viewer shows at most, a box each; default 5,000. The page count of a PDF from outside is what its page
   * tree says, and 100,000 empty pages fit into a few MiB
   */
  maxPages?: number;
  /** Print button, from the page images; default true */
  print?: boolean;
  /** A click on a word of the text layer */
  onWordClick?: (word: Word, page: number) => void;
  /**
   * When `source.info` fails: the reason and whether a new attempt can help; default the general message and yes.
   * Without a new attempt the card offers the download, unless `download` is false (the file itself is gone)
   */
  describeError?: (error: unknown) => { message: string; retry: boolean; download?: boolean };
  /** Errors of text, search and print, for the app's log; the view goes on */
  onError?: (error: unknown) => void;
  /**
   * A layer of the app's own on each page, over the text and the marks, called once per page when the pages are
   * built. It lies in the sheet, so what the app places in it in percent of the page turns and zooms with the page,
   * for example numbered labels at the marks. The layer lets clicks through; elements in it take them with
   * `pointer-events: auto`. `size` is the page in points, like the boxes of words and marks. The page cuts off what
   * reaches over its edge. If it returns a function, the viewer calls it when it goes
   */
  pageOverlay?: (page: number, element: HTMLElement, size: PageSize) => unknown;
  /**
   * The toolbar laid out for a narrow column, as the container query below 30rem does; for apps that turn the size
   * container off. The class `pdf-viewer-narrow` on the `.pdf-viewer` element does the same
   */
  narrow?: boolean;
  /**
   * A group of the app's own at the end of the toolbar, for buttons the viewer does not know, such as opening the file
   * in a tab of its own: so the app needs no second bar above the viewer. Called once with the empty group; it stays
   * while there are no pages, for buttons that help then too. If it returns a function, the viewer calls it when it goes
   */
  toolbarEnd?: (element: HTMLElement) => unknown;
  /**
   * A row of the app's own between the toolbar and the pages, for a control that belongs to the document, such as
   * where a clicked word goes. Called once with the empty row, like `toolbarEnd`
   */
  belowToolbar?: (element: HTMLElement) => unknown;
}

export interface PdfViewerState {
  page: number;
  pages: number;
  zoom: number;
  rotation: Rotation;
}

export interface PdfViewer {
  goToPage: (page: number) => void;
  /** 1 fills the width of the area */
  setZoom: (zoom: number) => void;
  rotate: () => void;
  /** Searches like the field in the toolbar and shows the first match; "" clears */
  search: (query: string) => Promise<void>;
  /** Marks of the app's own, for example where a value was found; shown under the matches of the search */
  setMarks: (marks: SearchHit[]) => void;
  /** Scrolls the first box of a mark into the middle, or to its page when it has none on the page; in points like the marks */
  show: (mark: SearchHit) => void;
  state: () => PdfViewerState;
  /** Stops listening and takes the viewer out of the element */
  destroy: () => void;
}

function toolbarFor(v: ViewerState) {
  const { options } = v;
  return createToolbar(v.doc, v.labels, {
    goToPage: (page) => goToPage(v, page),
    step: (by) => goToPage(v, v.page + by),
    zoomStep: (by) => setZoom(v, nextZoom(v.zoom, by)),
    fitWidth: () => setZoom(v, 1),
    fitPage: () => {
      const page = v.page;
      setZoom(v, fitPageZoom(innerSize(v), v.pages[page - 1]?.size ?? A4, v.rotation));
      // The whole page in view, in the middle: a jump with room above would push its foot out of an area without padding
      centerPage(v, page);
    },
    rotate: () => rotate(v),
    search: options.source.search ? (query) => void runSearch(v, query) : null,
    match: (by) => showMatch(v, (v.search?.current ?? 0) + by),
    print: options.print === false ? null : () => void print(v),
    download: options.download?.toolbar === false ? null : (options.download ?? null),
  });
}

/**
 * Hands an element of the app's own (`toolbarEnd`, `belowToolbar`) to its function once; returns what the app gave to
 * clean it up. Errors in either go to onError
 */
function handSlot(v: ViewerState, fill: ((element: HTMLElement) => unknown) | undefined, element: HTMLElement): () => void {
  if (!fill) return () => {};
  try {
    const done = fill(element);
    if (typeof done === "function") {
      return () => {
        try {
          done();
        } catch (error) {
          v.onError(error);
        }
      };
    }
  } catch (error) {
    v.onError(error);
  }
  return () => {};
}

/** Scroll, size, gestures and clicks on words; returns what stops them */
function listen(v: ViewerState): () => void {
  let frame = 0;
  const onScroll = () => {
    if (frame) return;
    frame = v.win.requestAnimationFrame(() => {
      frame = 0;
      updatePage(v);
    });
  };
  v.area.addEventListener("scroll", onScroll, { passive: true });
  const resize = v.win.ResizeObserver ? new v.win.ResizeObserver(() => measure(v)) : null;
  resize?.observe(v.area);
  const detachGestures = attachZoomGestures(v.area, { zoom: () => v.zoom, onZoom: (zoom, at) => setZoom(v, zoom, at) });
  const onClick = (event: Event) => {
    const onWordClick = v.options.onWordClick;
    const target = event.target;
    if (!onWordClick || !(target instanceof v.win.Element)) return;
    // Whoever just marked text wanted to copy it, not to pick the word under the pointer
    if (v.win.getSelection()?.isCollapsed === false) return;
    const box = target.closest<HTMLElement>(".pdf-viewer-page");
    const page = box ? v.pages[Number(box.dataset.page) - 1] : undefined;
    const word = page?.wordAt(target);
    if (page && word) onWordClick(word, page.number);
  };
  v.area.addEventListener("click", onClick);
  return () => {
    v.area.removeEventListener("scroll", onScroll);
    v.area.removeEventListener("click", onClick);
    if (frame) v.win.cancelAnimationFrame(frame);
    resize?.disconnect();
    detachGestures();
  };
}

/**
 * Builds the viewer into `element` and loads the document. The element needs a height (the pages scroll inside);
 * the styles come from `@speicherstadt/pdf/viewer.css`.
 */
export function createPdfViewer(element: HTMLElement, options: PdfViewerOptions): PdfViewer {
  const doc = element.ownerDocument;
  const win = doc.defaultView;
  if (!win) throw new TypeError("the element must belong to a document with a window");
  const root = create(doc, "div", options.narrow ? "pdf-viewer pdf-viewer-narrow" : "pdf-viewer");
  const area = create(doc, "div", "pdf-viewer-area");
  // A scrolling area must be reachable with the keyboard (axe: scrollable-region-focusable); keys zoom in it
  area.tabIndex = 0;
  area.setAttribute("role", "region");
  const stack = create(doc, "div", "pdf-viewer-pages");
  area.append(stack);
  const v: ViewerState = {
    doc,
    win: win as Window & typeof globalThis,
    labels: { ...DEFAULT_LABELS, ...options.labels },
    options,
    onError: options.onError ?? (() => {}),
    area,
    stack,
    toolbar: null,
    pages: [],
    zoom: 1,
    rotation: 0,
    page: 1,
    wanted: null,
    search: null,
    marks: [],
    printing: false,
    destroyed: false,
    observer: null,
    overlays: [],
    paint: () => paintMarks(v),
  };
  area.setAttribute("aria-label", v.labels.pages);
  v.toolbar = toolbarFor(v);
  const end = options.toolbarEnd ? create(doc, "div", "pdf-viewer-group pdf-viewer-app") : null;
  if (end) v.toolbar.element.append(end);
  const below = options.belowToolbar ? create(doc, "div", "pdf-viewer-below-toolbar") : null;
  root.append(...[v.toolbar.element, below, area].filter((part) => part !== null));
  element.append(root);
  const slots = [end && handSlot(v, options.toolbarEnd, end), below && handSlot(v, options.belowToolbar, below)];
  const stop = listen(v);
  void load(v);
  return {
    goToPage: (page) => goToPage(v, page),
    setZoom: (zoom) => setZoom(v, zoom),
    rotate: () => rotate(v),
    search: (query) => runSearch(v, query),
    setMarks: (marks) => {
      v.marks = marks;
      paintMarks(v);
    },
    show: (mark) => show(v, mark),
    state: () => ({ page: v.page, pages: v.pages.length, zoom: v.zoom, rotation: v.rotation }),
    destroy: () => {
      if (v.destroyed) return;
      v.destroyed = true;
      v.observer?.disconnect();
      // Also when the app's onError throws on an error of its own cleanup: the viewer goes all the same
      try {
        takeOverlays(v);
      } finally {
        try {
          for (const done of slots) done?.();
        } finally {
          stop();
          root.remove();
        }
      }
    },
  };
}
