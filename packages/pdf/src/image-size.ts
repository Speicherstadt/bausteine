import type { PageSize } from "./types.ts";

/**
 * Width in pixels for the image of a page: the wanted one, or the largest whose image stays within `maxPixels`. The
 * bitmap is memory of the worker, and a PDF may claim any page size. Null when not even one pixel of width fits or the
 * page has no area.
 */
export function imageWidth(page: PageSize, wanted: number, maxPixels: number): number | null {
  if (!(page.width > 0 && page.height > 0 && Number.isFinite(page.width + page.height))) return null;
  const ratio = page.height / page.width;
  // Largest w with (w + 1) × (w × ratio + 2) ≤ maxPixels: one row and one column more than computed, because the
  // renderer rounds the edges of the page outwards. Solved in the form that stays exact for very flat pages
  const linear = 2 + ratio;
  const largest = (2 * (maxPixels - 2)) / (linear + Math.sqrt(linear * linear + 4 * ratio * (maxPixels - 2)));
  const width = Math.floor(Math.min(wanted, largest));
  return width >= 1 ? width : null;
}

export type Dimensions =
  | { width: number; longestEdge?: never; dpi?: never }
  | { longestEdge: number; width?: never; dpi?: never }
  | { dpi: number; width?: never; longestEdge?: never };

/** Exact output. Only the numeric shorthand for a width allows shrinking to fit the pixel budget. */
export type PageImageOptions = Dimensions & { format?: "auto" | "png"; signal?: AbortSignal };

/** Keep the signal and any other properties of the caller out of the worker message. */
export function imageTarget(options: number | PageImageOptions): number | Dimensions {
  if (typeof options === "number") {
    if (!(options >= 1)) throw new RangeError("width must be at least 1 pixel");
    return Math.min(options, Number.MAX_SAFE_INTEGER);
  }
  const { width, longestEdge, dpi, format } = options ?? {};
  if (format !== undefined && format !== "auto" && format !== "png") throw new RangeError("unknown image format");
  if ([width, longestEdge, dpi].filter((value) => value !== undefined).length !== 1) throw new RangeError("choose one of width, longestEdge and dpi");
  if (dpi !== undefined && Number.isFinite(dpi) && dpi > 0) return { dpi };
  if (width !== undefined && Number.isSafeInteger(width) && width > 0) return { width };
  if (longestEdge !== undefined && Number.isSafeInteger(longestEdge) && longestEdge > 0) return { longestEdge };
  throw new RangeError("expected a positive whole number of pixels or a positive resolution");
}

/** Round each axis from PDF points, never from an already rounded width. */
export function exactSize(page: PageSize, target: Dimensions): PageSize {
  // Multiply before dividing so that e.g. 182 × 1200 / 448 rounds up from exactly 487.5.
  const length = (side: number) => {
    if (target.dpi !== undefined) return (side * target.dpi) / 72;
    if (target.longestEdge !== undefined) return (side * target.longestEdge) / Math.max(page.width, page.height);
    return (side * target.width) / page.width;
  };
  return { width: Math.max(1, Math.round(length(page.width))), height: Math.max(1, Math.round(length(page.height))) };
}
