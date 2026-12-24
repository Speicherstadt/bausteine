/*
 * The toolbar of the viewer, from the parts the app lists in its order: paging with a field for the page number, zoom,
 * fit page, rotate, search with its matches, print, download, a spacer and elements of the app's own. It shows the
 * state it is given and reports clicks; the viewer decides. It measures its own width and lays itself out narrow below
 * 30rem, without a size container (Chromium leaves out fields in some of them).
 */
import { create } from "./dom.ts";
import { type IconName, icon } from "./viewer-icons.ts";
import type { PdfViewerLabels } from "./viewer-labels.ts";
import { MAX_ZOOM, MIN_ZOOM } from "./view.ts";
import { createOverflow, type Overflow } from "./viewer-overflow.ts";

/** A built-in part of the toolbar, or an element of the app's own, which stays shown also without pages */
export type ToolbarItem = "pages" | "zoom" | "fit" | "rotate" | "search" | "print" | "download" | "spacer" | HTMLElement;

/** The toolbar when the app lists none: search and download only where the viewer has them */
export const DEFAULT_TOOLBAR: readonly ToolbarItem[] = ["pages", "zoom", "fit", "rotate", "search", "print", "download"];

export interface ToolbarState {
  page: number;
  pages: number;
  zoom: number;
  search: { total: number; current: number; more: boolean; busy: boolean; query: string } | null;
  printing: boolean;
}

export interface ToolbarActions {
  goToPage: (page: number) => void;
  step: (by: -1 | 1) => void;
  zoomStep: (by: -1 | 1) => void;
  fitWidth: () => void;
  fitPage: () => void;
  rotate: () => void;
  search: ((query: string) => void) | null;
  match: (by: -1 | 1) => void;
  print: () => void;
  download: { url: string; filename?: string } | null;
}

export interface Toolbar {
  element: HTMLElement;
  update: (state: ToolbarState) => void;
  /** Stops measuring its width */
  stop: () => void;
}

type Doc = Pick<Document, "createElement" | "createElementNS">;

/**
 * A button that stays in the tab order when it has nothing to do (`aria-disabled`): a disabled button would drop the
 * focus of whoever just pressed it at the first or last page. The tooltip repeats the name.
 */
function button(doc: Doc, label: string, name: IconName | null, onClick: () => void): HTMLButtonElement {
  const element = create(doc, "button", "pdf-viewer-button");
  element.type = "button";
  element.setAttribute("aria-label", label);
  element.title = label;
  if (name) element.append(icon(doc, name));
  element.addEventListener("click", () => {
    if (element.getAttribute("aria-disabled") !== "true") onClick();
  });
  return element;
}

const disable = (element: HTMLElement, disabled: boolean) => {
  if (disabled) element.setAttribute("aria-disabled", "true");
  else element.removeAttribute("aria-disabled");
};

const group = (doc: Doc, name: string, ...children: HTMLElement[]) => {
  const element = create(doc, "div", `pdf-viewer-group ${name}`);
  element.append(...children);
  return element;
};

function pageControls(doc: Doc, labels: PdfViewerLabels, actions: ToolbarActions) {
  const previous = button(doc, labels.previousPage, "up", () => actions.step(-1));
  const next = button(doc, labels.nextPage, "down", () => actions.step(1));
  const field = create(doc, "input", "pdf-viewer-page-field");
  field.type = "text";
  field.inputMode = "numeric";
  field.autocomplete = "off";
  field.setAttribute("aria-label", labels.pageNumber);
  const count = create(doc, "span", "pdf-viewer-page-count");
  let shown = 1;
  const jump = () => {
    const wanted = Number.parseInt(field.value, 10);
    if (Number.isFinite(wanted)) actions.goToPage(wanted);
    // The page it went to, also when the number lay beyond the document
    field.value = String(shown);
  };
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      jump();
    } else if (event.key === "Escape") field.value = String(shown);
  });
  field.addEventListener("change", jump);
  const update = (state: ToolbarState) => {
    shown = state.page;
    // Not while someone types into it
    if (field.ownerDocument.activeElement !== field || field.value === "") field.value = String(state.page);
    count.textContent = labels.pageCount(state.pages);
    disable(previous, state.page <= 1);
    disable(next, state.page >= state.pages);
  };
  // Arrows of their own class: the narrow toolbar leaves them out, there the pages scroll and the field jumps
  previous.classList.add("pdf-viewer-step");
  next.classList.add("pdf-viewer-step");
  return { element: group(doc, "pdf-viewer-paging", previous, field, count, next), update };
}

function zoomControls(doc: Doc, labels: PdfViewerLabels, actions: ToolbarActions) {
  const out = button(doc, labels.zoomOut, "minus", () => actions.zoomStep(-1));
  const value = button(doc, labels.fitWidth, null, actions.fitWidth);
  value.classList.add("pdf-viewer-zoom-value");
  const into = button(doc, labels.zoomIn, "plus", () => actions.zoomStep(1));
  const update = (state: ToolbarState) => {
    const shown = labels.zoomValue(Math.round(state.zoom * 100));
    value.textContent = shown;
    // The name starts with what the button shows, so speech input finds it (WCAG 2.5.3)
    value.setAttribute("aria-label", `${shown}, ${labels.fitWidth}`);
    value.title = labels.fitWidth;
    disable(out, state.zoom <= MIN_ZOOM);
    disable(into, state.zoom >= MAX_ZOOM);
  };
  return { element: group(doc, "pdf-viewer-zoom", out, value, into), update };
}

/**
 * In a narrow toolbar the search stands as a button until it is wanted, so it takes no row of its own; viewer.css shows
 * either the button or the field. Open it stays while words stand in the field; Escape in the empty field ends a search
 * that still stands (`clear`) and closes it
 */
function searchToggle(doc: Doc, labels: PdfViewerLabels, form: HTMLElement, field: HTMLInputElement, clear: () => void) {
  const toggle = button(doc, labels.search, "search", () => {
    setOpen(true);
    field.focus();
  });
  toggle.classList.add("pdf-viewer-search-toggle");
  const setOpen = (open: boolean) => {
    form.toggleAttribute("data-open", open);
    toggle.setAttribute("aria-expanded", String(open));
  };
  setOpen(false);
  field.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || field.value !== "") return;
    // Emptied by hand the field fires no search event: the search would stand and open the field again
    clear();
    setOpen(false);
    // The button shows only once the search is closed, and only in a narrow toolbar: in a wide one the field stays and keeps the focus
    const shown = field.ownerDocument.defaultView?.getComputedStyle(toggle).display !== "none";
    if (shown) toggle.focus();
  });
  return { toggle, setOpen };
}

function searchControls(doc: Doc, labels: PdfViewerLabels, actions: ToolbarActions, search: (query: string) => void) {
  const form = create(doc, "form", "pdf-viewer-group pdf-viewer-search");
  form.setAttribute("role", "search");
  const field = create(doc, "input", "pdf-viewer-search-field");
  field.type = "search";
  field.autocomplete = "off";
  field.spellcheck = false;
  field.maxLength = 256;
  field.placeholder = labels.search;
  field.setAttribute("aria-label", labels.search);
  // Announced when it changes: the number of matches and where the view stands
  const status = create(doc, "span", "pdf-viewer-search-status");
  status.setAttribute("role", "status");
  const previous = button(doc, labels.previousMatch, "previous", () => actions.match(-1));
  const next = button(doc, labels.nextMatch, "next", () => actions.match(1));
  let sent = "";
  let shown: ToolbarState["search"] = null;
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    // Enter again on the same words goes on to the next match, with Shift back; without matches (a failed search) it searches again
    const same = field.value === sent && sent !== "" && shown?.query === sent;
    if (same && shown?.busy) return;
    if (same && (shown?.total ?? 0) > 0) actions.match(1);
    else {
      sent = field.value;
      search(field.value);
    }
  });
  field.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      actions.match(-1);
    }
  });
  // The clear button of the field and Escape empty it
  field.addEventListener("search", () => {
    if (field.value === "" && sent !== "") {
      sent = "";
      search("");
    }
  });
  const { toggle, setOpen } = searchToggle(doc, labels, form, field, () => {
    if (sent === "" && !shown?.query) return;
    sent = "";
    search("");
  });
  form.append(toggle, icon(doc, "search"), field, status, previous, next);
  const update = (state: ToolbarState) => {
    const s = state.search;
    shown = s;
    if (s?.query) setOpen(true);
    // A search the app started shows its words in the field, unless someone types there
    const query = s?.query ?? "";
    if (query !== sent && field.ownerDocument.activeElement !== field) {
      field.value = query;
      sent = query;
    }
    status.textContent =
      !s || s.query === "" ? "" : s.busy ? labels.searching : s.total === 0 ? labels.noMatches : labels.matchStatus(s.current + 1, s.total, s.more);
    disable(previous, !s || s.total < 2);
    disable(next, !s || s.total < 2);
  };
  return { element: form, update };
}

/** Only links within the web: an app that passes a `javascript:` URL by mistake gets no button */
export function safeUrl(url: string, base: string): string | null {
  try {
    const parsed = new URL(url, base);
    return ["http:", "https:", "blob:"].includes(parsed.protocol) ? parsed.href : null;
  } catch {
    return null;
  }
}

function downloadLink(doc: Doc, labels: PdfViewerLabels, download: { url: string; filename?: string }, base: string) {
  const href = safeUrl(download.url, base);
  if (!href) return null;
  const link = create(doc, "a", "pdf-viewer-button pdf-viewer-download");
  link.href = href;
  link.download = download.filename ?? "";
  link.setAttribute("aria-label", labels.download);
  link.title = labels.download;
  link.append(icon(doc, "download"));
  return link;
}

/** What a part shows when: without pages only the download and the app's own; with one page no paging */
type Part = { element: HTMLElement; update?: (state: ToolbarState) => void; shown?: (state: ToolbarState) => boolean };

const withPages = (state: ToolbarState) => state.pages > 0;

function part(doc: Doc & { baseURI: string }, labels: PdfViewerLabels, actions: ToolbarActions, item: ToolbarItem): Part | null {
  if (typeof item !== "string") return { element: item };
  switch (item) {
    case "pages":
      return { ...pageControls(doc, labels, actions), shown: (state) => state.pages > 1 };
    case "zoom":
      return { ...zoomControls(doc, labels, actions), shown: withPages };
    case "fit": {
      // The narrow toolbar leaves it out: a narrow column fills its width anyway
      const fit = button(doc, labels.fitPage, "fitPage", actions.fitPage);
      fit.classList.add("pdf-viewer-fit");
      return { element: fit, shown: withPages };
    }
    case "rotate":
      return { element: button(doc, labels.rotate, "rotate", actions.rotate), shown: withPages };
    case "search":
      return actions.search ? { ...searchControls(doc, labels, actions, actions.search), shown: withPages } : null;
    case "print": {
      const print = button(doc, labels.print, "print", actions.print);
      return { element: print, update: (state) => disable(print, state.printing), shown: withPages };
    }
    case "download": {
      const link = actions.download ? downloadLink(doc, labels, actions.download, doc.baseURI) : null;
      return link ? { element: link } : null;
    }
    case "spacer":
      return { element: create(doc, "div", "pdf-viewer-spacer") };
  }
}

/**
 * Below 30rem of its own width the toolbar is narrow (`data-narrow`) and stays one row, with what does not fit behind
 * „More“; measured, as size containers fail in Chromium. Returns what stops it and what lays it out again
 */
function watchWidth(element: HTMLElement, overflow: Overflow, items: readonly ToolbarItem[]) {
  const win = element.ownerDocument.defaultView;
  let width = 0;
  const layout = () => overflow.fit(width, element.hasAttribute("data-narrow"));
  if (!win?.ResizeObserver) return { layout, stop: overflow.stop };
  const rem = Number.parseFloat(win.getComputedStyle(element.ownerDocument.documentElement).fontSize) || 16;
  const observer = new win.ResizeObserver((entries) => {
    const measured = entries.find((entry) => entry.target === element)?.contentRect.width ?? width;
    // Not yet laid out (0): it stays as it was
    if (measured <= 0) return;
    width = measured;
    element.toggleAttribute("data-narrow", width < 30 * rem);
    layout();
  });
  observer.observe(element);
  // An app can change a label or show a button without resizing the toolbar or updating the viewer.
  for (const item of items) {
    if (typeof item !== "string") observer.observe(item, { box: "border-box" });
  }
  return {
    layout,
    stop: () => {
      observer.disconnect();
      overflow.stop();
    },
  };
}

export function createToolbar(doc: Doc & { baseURI: string }, labels: PdfViewerLabels, actions: ToolbarActions, items: readonly ToolbarItem[]): Toolbar {
  const element = create(doc, "div", "pdf-viewer-toolbar");
  element.setAttribute("role", "group");
  element.setAttribute("aria-label", labels.toolbar);
  const parts = items.map((item) => part(doc, labels, actions, item)).filter((p): p is Part => p !== null);
  element.append(...parts.map((p) => p.element));
  const overflow = createOverflow(
    element,
    labels,
    parts.map((p) => ({
      element: p.element,
      grows: p.element.classList.contains("pdf-viewer-spacer"),
      stays: p.element.classList.contains("pdf-viewer-search"),
    })),
  );
  const { layout, stop } = watchWidth(element, overflow, items);
  return {
    element,
    update: (state) => {
      for (const p of parts) {
        p.update?.(state);
        if (p.shown) p.element.hidden = !p.shown(state);
      }
      layout();
    },
    stop,
  };
}
