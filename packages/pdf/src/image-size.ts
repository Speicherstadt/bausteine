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
