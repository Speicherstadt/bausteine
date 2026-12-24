/*
 * A complete PDF viewer for the browser, without a framework: toolbar, pages as images with selectable text, zoom,
 * rotation, search with marked matches, download and print. The app gives where pages, text and matches come from
 * (usually its own routes around the reader), its labels and its colours; the PDF itself never reaches the browser.
 *
 *   const viewer = createPdfViewer(element, { source, labels, download: { url, filename } });
 *   viewer.destroy(); // when the element goes
 *
 * The toolbar is built from parts in the app's order (`toolbar`), or stands where the app puts it (`toolbar: false`
 * and `viewer.createToolbar`). The app styles it through the variables in viewer.css.
 */
import { create } from "./dom.ts";
import { attachZoomGestures } from "./gestures.ts";
import type { PageText, PdfInfo, SearchHit, SearchResult, Word, PageSize } from "./types.ts";
import { fitPageZoom, nextZoom, type Rotation } from "./view.ts";
import { DEFAULT_LABELS } from "./viewer-labels.ts";
import type { PdfViewerLabels } from "./viewer-labels.ts";
import {
  takeOverlays,
  A4,
  centerPage,
  goToPage,
  innerSize,
  load,
  measure,
  rotate,
  setZoom,
  updatePage,
  viewerState,
  type ViewerState,
} from "./viewer-layout.ts";
import { paintMarks, print, runSearch, show, showMatch } from "./viewer-marks.ts";
import { createToolbar, DEFAULT_TOOLBAR, type ToolbarItem } from "./viewer-toolbar.ts";

export type { PdfViewerLabels } from "./viewer-labels.ts";
export type { ToolbarItem } from "./viewer-toolbar.ts";
export { DEFAULT_TOOLBAR } from "./viewer-toolbar.ts";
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
   * The original file: for the card when the document cannot be shown, and for `"download"` in the toolbar. Without it
   * there is no download
   */
  download?: { url: string; filename?: string };
  /**
   * Pages the viewer shows at most, a box each; default 5,000. The page count of a PDF from outside is what its page
   * tree says, and 100,000 empty pages fit into a few MiB
   */
  maxPages?: number;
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
   * The parts of the toolbar above the pages, in this order: built-in ones by name and elements of the app's own;
   * default `DEFAULT_TOOLBAR`. `false` builds none, for an app that puts it elsewhere with `viewer.createToolbar`
   */
  toolbar?: readonly ToolbarItem[] | false;
}

export interface PdfViewerState {
  page: number;
  pages: number;
  zoom: number;
  rotation: Rotation;
  /** The search that stands: its words, the matches and which is shown (from 0); null without one */
  search: { query: string; total: number; current: number; more: boolean; busy: boolean } | null;
  printing: boolean;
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
  /** Fits the whole current page into the area */
  fitPage: () => void;
  /** Shows the next (1) or the previous (-1) match of the search */
  nextMatch: (by: -1 | 1) => void;
  /** Prints the pages from their images */
  print: () => Promise<void>;
  state: () => PdfViewerState;
  /** Calls `listener` now and on every change; returns what stops it */
  subscribe: (listener: (state: PdfViewerState) => void) => () => void;
  /**
   * A toolbar of these parts that follows the viewer, for the app to put where it wants; `destroy` stops it and takes
   * it out. The viewer takes it out when it goes
   */
  createToolbar: (items?: readonly ToolbarItem[]) => { element: HTMLElement; destroy: () => void };
  /** Stops listening and takes the viewer out of the element */
  destroy: () => void;
}

function fitPage(v: ViewerState) {
  const page = v.page;
  setZoom(v, fitPageZoom(innerSize(v), v.pages[page - 1]?.size ?? A4, v.rotation));
  // The whole page in view, in the middle: a jump with room above would push its foot out of an area without padding
  centerPage(v, page);
}

/** A toolbar that follows the viewer until `destroy`; the viewer stops those still standing when it goes */
function toolbarFor(v: ViewerState, items: readonly ToolbarItem[], standing: Set<() => void>) {
  const { options } = v;
  const toolbar = createToolbar(
    v.doc,
    v.labels,
    {
      goToPage: (page) => goToPage(v, page),
      step: (by) => goToPage(v, v.page + by),
      zoomStep: (by) => setZoom(v, nextZoom(v.zoom, by)),
      fitWidth: () => setZoom(v, 1),
      fitPage: () => fitPage(v),
      rotate: () => rotate(v),
      search: options.source.search ? (query) => void runSearch(v, query) : null,
      match: (by) => showMatch(v, (v.search?.current ?? 0) + by),
      print: () => void print(v),
      download: options.download ?? null,
    },
    items,
  );
  toolbar.update(viewerState(v));
  v.listeners.add(toolbar.update);
  const destroy = () => {
    v.listeners.delete(toolbar.update);
    toolbar.stop();
    toolbar.element.remove();
    standing.delete(destroy);
  };
  standing.add(destroy);
  return { element: toolbar.element, destroy };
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
  const root = create(doc, "div", "pdf-viewer");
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
    listeners: new Set(),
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
  const toolbars = new Set<() => void>();
  if (options.toolbar !== false) root.append(toolbarFor(v, options.toolbar ?? DEFAULT_TOOLBAR, toolbars).element);
  root.append(area);
  element.append(root);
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
    fitPage: () => fitPage(v),
    nextMatch: (by) => showMatch(v, (v.search?.current ?? 0) + by),
    print: () => print(v),
    state: () => viewerState(v),
    subscribe: (listener) => {
      v.listeners.add(listener);
      listener(viewerState(v));
      return () => v.listeners.delete(listener);
    },
    createToolbar: (items = DEFAULT_TOOLBAR) => toolbarFor(v, items, toolbars),
    destroy: () => {
      if (v.destroyed) return;
      v.destroyed = true;
      v.observer?.disconnect();
      // Also when the app's onError throws on an error of its own cleanup: the viewer goes all the same
      try {
        takeOverlays(v);
      } finally {
        for (const destroy of [...toolbars]) destroy();
        v.listeners.clear();
        stop();
        root.remove();
      }
    },
  };
}
