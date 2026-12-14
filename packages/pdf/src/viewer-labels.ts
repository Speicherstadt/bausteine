/*
 * The words of the viewer. The defaults are English; an app passes its own, in its language, with `labels`.
 */

export interface PdfViewerLabels {
  /** Name of the toolbar */
  toolbar: string;
  /** The button of a narrow toolbar with the parts that do not fit into its row */
  more: string;
  /** Name of the scrolling area with the pages */
  pages: string;
  previousPage: string;
  nextPage: string;
  /** Name of the field with the page number */
  pageNumber: string;
  /** After the field: "of 12" */
  pageCount: (pages: number) => string;
  zoomOut: string;
  zoomIn: string;
  /** The button with the zoom in percent; a click fits the width again */
  fitWidth: string;
  zoomValue: (percent: number) => string;
  fitPage: string;
  rotate: string;
  search: string;
  previousMatch: string;
  nextMatch: string;
  /** "3 of 12"; `more` when the search stopped before the end */
  matchStatus: (current: number, total: number, more: boolean) => string;
  noMatches: string;
  searching: string;
  download: string;
  print: string;
  loading: string;
  /** Alternative text of a page image */
  pageImage: (page: number, pages: number) => string;
  pageError: (page: number) => string;
  retry: string;
  /** When the document cannot be shown at all and the app gives no reason of its own */
  documentError: string;
  /** Below the reason when no new attempt helps but the file can still be downloaded */
  downloadInstead: string;
}

export const DEFAULT_LABELS: PdfViewerLabels = {
  toolbar: "Document view",
  more: "More",
  pages: "Pages",
  previousPage: "Previous page",
  nextPage: "Next page",
  pageNumber: "Page",
  pageCount: (pages) => `of ${pages}`,
  zoomOut: "Zoom out",
  zoomIn: "Zoom in",
  fitWidth: "Fit width",
  zoomValue: (percent) => `${percent} %`,
  fitPage: "Fit page",
  rotate: "Rotate",
  search: "Search in document",
  previousMatch: "Previous match",
  nextMatch: "Next match",
  matchStatus: (current, total, more) => `${current} of ${total}${more ? "+" : ""}`,
  noMatches: "No matches",
  searching: "Searching…",
  download: "Download",
  print: "Print",
  loading: "Loading…",
  pageImage: (page, pages) => `Page ${page} of ${pages}`,
  pageError: (page) => `Page ${page} could not be shown.`,
  retry: "Try again",
  documentError: "The document could not be shown.",
  downloadInstead: "Download the file",
};
