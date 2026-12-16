/*
 * The state of a viewer and what changes its layout: loading the document, the pages, zoom, rotation and paging.
 * Plain functions on one state object; viewer.ts wires them to the toolbar and the events.
 */
import { create } from "./dom.ts";
import type { PageSize, PdfInfo, SearchHit } from "./types.ts";
import { clampPage, clampZoom, currentPage, type Rotation, rotateClockwise, scrollAnchor, scrollToAnchor, scrollTopForPage } from "./view.ts";
import type { PdfViewerLabels } from "./viewer-labels.ts";
import { createPage, type ViewerPage } from "./viewer-page.ts";
import { safeUrl } from "./viewer-toolbar.ts";
import type { PdfViewerOptions, PdfViewerState } from "./viewer.ts";

export interface Search {
  query: string;
  hits: SearchHit[];
  current: number;
  more: boolean;
  busy: boolean;
}

export interface ViewerState {
  doc: Document;
  win: Window & typeof globalThis;
  labels: PdfViewerLabels;
  options: PdfViewerOptions;
  onError: (error: unknown) => void;
  area: HTMLElement;
  stack: HTMLElement;
  /** Toolbars and the app (`subscribe`), told of every change */
  listeners: Set<(state: PdfViewerState) => void>;
  pages: ViewerPage[];
  zoom: number;
  rotation: Rotation;
  page: number;
  /** A page asked for before the document arrived; the view goes there once the pages stand */
  wanted: number | null;
  search: Search | null;
  marks: SearchHit[];
  printing: boolean;
  destroyed: boolean;
  observer: IntersectionObserver | null;
  /** What `pageOverlay` returned, to call when the viewer goes */
  overlays: (() => void)[];
  /** Paints the marks again after the pages were built */
  paint: () => void;
}

/** Without a size from the reader (pages after its `maxPages`): A4 upright, in points */
export const A4: PageSize = { width: 595, height: 842 };
/** Pages load this far ahead of the visible area */
const NEAR = "400px";
/** Pages shown when the app sets no `maxPages`: a box each, so a tab with a hundred thousand would hang */
const MAX_PAGES = 5000;
/** Space above a page the view jumps to */
const JUMP_MARGIN = 8;

export function viewerState(v: ViewerState): PdfViewerState {
  const s = v.search;
  return {
    page: v.page,
    pages: v.pages.length,
    zoom: v.zoom,
    rotation: v.rotation,
    printing: v.printing,
    search: s && { query: s.query, total: s.hits.length, current: s.current, more: s.more, busy: s.busy },
  };
}

/** Tells the toolbars and the app; an error in the app's listener goes to onError */
export function refresh(v: ViewerState): void {
  const state = viewerState(v);
  for (const listener of v.listeners) {
    try {
      listener(state);
    } catch (error) {
      v.onError(error);
    }
  }
}

/** The area without its padding, in CSS pixels */
export function innerSize(v: ViewerState): { width: number; height: number } {
  const style = v.win.getComputedStyle(v.area);
  const pad = (a: string, b: string) => (Number.parseFloat(a) || 0) + (Number.parseFloat(b) || 0);
  return {
    width: v.area.clientWidth - pad(style.paddingLeft, style.paddingRight),
    height: v.area.clientHeight - pad(style.paddingTop, style.paddingBottom),
  };
}

/** Tells the pages how wide they stand, for the `sizes` of their images */
export function measure(v: ViewerState): void {
  const { width } = innerSize(v);
  for (const p of v.pages) p.setWidth(width > 0 ? width * v.zoom : null);
}

const tops = (v: ViewerState) => v.pages.map((p) => p.element.offsetTop);

export function updatePage(v: ViewerState): void {
  const next = v.pages.length === 0 ? 1 : currentPage(tops(v), v.area.scrollTop, v.area.clientHeight, v.area.scrollHeight);
  if (next === v.page) return;
  v.page = next;
  refresh(v);
}

/** Zoom and rotation keep the middle of what is visible in place, or the point under the pointer */
function keepPlace(v: ViewerState, change: () => void, at?: { x: number; y: number }) {
  const anchor = scrollAnchor(v.area, at);
  change();
  measure(v);
  const target = scrollToAnchor(anchor, v.area);
  v.area.scrollLeft = target.scrollLeft;
  if (target.scrollTop !== null) v.area.scrollTop = target.scrollTop;
  updatePage(v);
  refresh(v);
}

export function setZoom(v: ViewerState, zoom: number, at?: { x: number; y: number }): void {
  const clamped = clampZoom(zoom);
  if (clamped === v.zoom) return;
  keepPlace(
    v,
    () => {
      v.zoom = clamped;
      v.stack.style.setProperty("width", `${clamped * 100}%`);
    },
    at,
  );
}

export function rotate(v: ViewerState): void {
  keepPlace(v, () => {
    v.rotation = rotateClockwise(v.rotation);
    for (const p of v.pages) p.setRotation(v.rotation);
  });
}

export function goToPage(v: ViewerState, page: number): void {
  if (v.pages.length === 0) {
    v.wanted = page;
    return;
  }
  const target = clampPage(page, v.pages.length);
  v.pages[target - 1]?.load();
  v.area.scrollTop = scrollTopForPage(tops(v), target, JUMP_MARGIN);
  v.page = target;
  refresh(v);
}

/** Scrolls a page into the middle of the area; one higher than the area to its top */
export function centerPage(v: ViewerState, page: number): void {
  const target = v.pages[clampPage(page, v.pages.length) - 1];
  if (!target) return;
  target.load();
  const room = Math.max(0, (v.area.clientHeight - target.element.offsetHeight) / 2);
  v.area.scrollTop = Math.max(0, target.element.offsetTop - room);
  v.page = target.number;
  refresh(v);
}

/** Every page as a box of its size at once, so paging and the scroll bar are right; images and text load when near */
function buildPages(v: ViewerState, info: PdfInfo) {
  v.observer?.disconnect();
  const keepFocus = () => v.area.focus({ preventScroll: true });
  const { doc, labels, onError } = v;
  const count = Math.min(Math.max(0, Math.floor(info.pages)), v.options.maxPages ?? MAX_PAGES) || 0;
  v.pages = Array.from({ length: count }, (_, index) =>
    createPage({ doc, number: index + 1, pages: count, size: info.sizes[index] ?? A4, labels, source: v.options.source, keepFocus, onError }),
  );
  v.stack.replaceChildren(...v.pages.map((p) => p.element));
  for (const p of v.pages) p.setRotation(v.rotation);
  handOverlays(v);
  const Observer = v.win.IntersectionObserver;
  if (Observer) {
    v.observer = new Observer(
      (entries) => {
        for (const entry of entries) v.pages[Number((entry.target as HTMLElement).dataset.page) - 1]?.setNear(entry.isIntersecting);
      },
      { root: v.area, rootMargin: NEAR },
    );
    for (const p of v.pages) v.observer.observe(p.element);
  } else for (const p of v.pages) p.setNear(true);
  v.page = 1;
  measure(v);
  v.paint();
  refresh(v);
  const wanted = v.wanted;
  v.wanted = null;
  if (wanted !== null) goToPage(v, wanted);
}

/** The app's own layer on each page; an error in the app's code costs its layer, not the pages */
function handOverlays(v: ViewerState) {
  takeOverlays(v);
  const give = v.options.pageOverlay;
  if (!give) return;
  for (const p of v.pages) {
    try {
      const done = give(p.number, p.overlay, p.size);
      if (typeof done === "function") v.overlays.push(() => done());
    } catch (error) {
      v.onError(error);
    }
  }
}

export function takeOverlays(v: ViewerState): void {
  const done = v.overlays;
  v.overlays = [];
  for (const take of done) {
    try {
      take();
    } catch (error) {
      v.onError(error);
    }
  }
}

/** Instead of the pages: the reason, and a new attempt or the download */
function showError(v: ViewerState, error: unknown) {
  const { doc, labels, options } = v;
  const { message, retry, download = true } = options.describeError?.(error) ?? { message: labels.documentError, retry: true };
  const card = create(doc, "div", "pdf-viewer-error");
  card.setAttribute("role", "alert");
  card.append(create(doc, "p", "", message));
  const href = options.download && download ? safeUrl(options.download.url, doc.baseURI) : null;
  if (retry) {
    const again = create(doc, "button", "pdf-viewer-button pdf-viewer-retry", labels.retry);
    again.type = "button";
    again.addEventListener("click", () => {
      // The button goes with the new attempt: the focus stays in the area (WCAG 2.4.3)
      v.area.focus({ preventScroll: true });
      void load(v);
    });
    card.append(again);
  } else if (href) {
    const link = create(doc, "a", "pdf-viewer-button pdf-viewer-retry", labels.downloadInstead);
    link.href = href;
    link.download = options.download?.filename ?? "";
    card.append(link);
  }
  v.stack.replaceChildren(card);
}

export async function load(v: ViewerState): Promise<void> {
  v.pages = [];
  v.stack.replaceChildren(create(v.doc, "p", "pdf-viewer-loading", v.labels.loading));
  refresh(v);
  try {
    const info = await v.options.source.info();
    if (!v.destroyed) buildPages(v, info);
  } catch (error) {
    if (!v.destroyed) showError(v, error);
  }
}
