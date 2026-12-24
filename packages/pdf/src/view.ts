/*
 * The arithmetic of a page view in the browser, without DOM and without a framework: zoom steps, rotation, the width a
 * page is shown at, the current page while scrolling, and the spot that stays in place when zoom or rotation change.
 * Buttons, labels and styles are the app's: it builds its toolbar from these numbers.
 */
import type { PageSize } from "./types.ts";

/** Zoom as a factor: 1 fills the width of the view. From half the width to four times */
export const ZOOM_STEPS: readonly number[] = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];

/**
 * The next step larger (`1`) or smaller (`-1`) than `zoom`. At the end of the steps the zoom stays where it is, so a
 * button there can compare the result with `zoom` to know it has nothing to do.
 */
export function nextZoom(zoom: number, direction: 1 | -1, steps: readonly number[] = ZOOM_STEPS): number {
  // The tolerance keeps a zoom that came from a calculation (1.2499999) on its own step
  const next = direction === 1 ? steps.find((step) => step > zoom + 0.001) : steps.findLast((step) => step < zoom - 0.001);
  return next ?? zoom;
}

/** Clockwise, in degrees. Only the view turns; the file stays as it is */
export type Rotation = 0 | 90 | 180 | 270;

/** A quarter turn further clockwise */
export const rotateClockwise = (rotation: Rotation): Rotation => ((rotation + 90) % 360) as Rotation;

/** Whether the page lies on its side, so that its width and height swap on screen */
export const isSideways = (rotation: Rotation): boolean => rotation === 90 || rotation === 270;

/** Width divided by height of the page as it stands on screen, for `aspect-ratio` of the box around it */
export const displayAspectRatio = (size: PageSize, rotation: Rotation): number => (isSideways(rotation) ? size.height / size.width : size.width / size.height);

/**
 * Width in CSS pixels of a page's image before it is turned, when an upright page is `uprightWidth` wide. A page on its
 * side also fills that width, so on screen it is `uprightWidth × width / height` high, and that is the width of its
 * image. A page without height (a PDF may claim one with `/UserUnit 0`) stays at `uprightWidth` instead of dividing by
 * zero. At least 1.
 */
export function imageDisplayWidth(uprightWidth: number, size: PageSize, rotation: Rotation): number {
  const factor = isSideways(rotation) && size.height > 0 ? size.width / size.height : 1;
  return Math.max(1, Math.round(uprightWidth * factor));
}

/** The smallest of the offered image widths that is at least `wanted`, or the largest if none is */
export function offeredWidth(widths: readonly number[], wanted: number): number {
  const sorted = [...widths].sort((a, b) => a - b);
  if (sorted.length === 0) throw new RangeError("offeredWidth needs at least one width");
  return sorted.find((width) => width >= wanted) ?? (sorted.at(-1) as number);
}

/**
 * The page that counts as the current one, from 1: the last whose top edge lies above the middle of the visible area.
 * `pageTops` are the top edges of the pages in the scrolling area (`offsetTop`), in order. With `scrollHeight`, a view at
 * its top shows the first page and one at its bottom the last: a page lower than half the area (zoomed out, on its
 * side, on a phone) would otherwise never get its top above the middle.
 */
export function currentPage(pageTops: readonly number[], scrollTop: number, viewportHeight: number, scrollHeight?: number): number {
  if (pageTops.length === 0 || scrollTop <= 0) return 1;
  if (scrollHeight !== undefined && scrollTop + viewportHeight >= scrollHeight - 1) return pageTops.length;
  const middle = scrollTop + viewportHeight / 2;
  return (
    Math.max(
      pageTops.findLastIndex((top) => top <= middle),
      0,
    ) + 1
  );
}

/** What the scrolling area tells about itself, as on an `HTMLElement` */
export interface ScrollBox {
  scrollLeft: number;
  scrollTop: number;
  scrollWidth: number;
  scrollHeight: number;
  clientWidth: number;
  clientHeight: number;
}

/**
 * A spot of the content as a share of its width and height, and where in the visible area it stood (`atX`, `atY`, in
 * CSS pixels from its top-left corner). `y` is null while the view stands at its top and is to stay there.
 */
export interface ScrollAnchor {
  x: number;
  y: number | null;
  atX: number;
  atY: number;
}

/**
 * The spot to keep before zoom or rotation change. Without `at`, the middle of what is visible, and a view at its top
 * stays there, so whoever zooms in from the start reads the head of the page. With `at`, the point under the pointer
 * or between two fingers, in CSS pixels from the top-left corner of the visible area: it stays under them.
 */
export function scrollAnchor(box: ScrollBox, at?: { x: number; y: number }): ScrollAnchor {
  const atX = at?.x ?? box.clientWidth / 2;
  const atY = at?.y ?? box.clientHeight / 2;
  const share = (offset: number, point: number, content: number) => (content > 0 ? (offset + point) / content : 0);
  return {
    x: share(box.scrollLeft, atX, box.scrollWidth),
    y: !at && box.scrollTop === 0 ? null : share(box.scrollTop, atY, box.scrollHeight),
    atX,
    atY,
  };
}

/**
 * Where to scroll after the change, so that the anchor stands where it stood: set `scrollLeft`, and `scrollTop` unless
 * it is null (the view stays at its top). The browser clamps values beyond the content.
 */
export function scrollToAnchor(
  anchor: ScrollAnchor,
  box: Pick<ScrollBox, "scrollWidth" | "scrollHeight" | "clientWidth" | "clientHeight">,
): {
  scrollLeft: number;
  scrollTop: number | null;
} {
  return {
    scrollLeft: anchor.x * box.scrollWidth - anchor.atX,
    scrollTop: anchor.y === null ? null : anchor.y * box.scrollHeight - anchor.atY,
  };
}

/** The smallest and largest zoom a view allows: the ends of the steps */
export const MIN_ZOOM = ZOOM_STEPS[0] as number;
export const MAX_ZOOM = ZOOM_STEPS[ZOOM_STEPS.length - 1] as number;

/** Keeps a zoom from a gesture within the steps; something that is not a number becomes 1 */
export const clampZoom = (zoom: number, min = MIN_ZOOM, max = MAX_ZOOM): number => (Number.isFinite(zoom) ? Math.min(max, Math.max(min, zoom)) : 1);

/**
 * The zoom at which the whole page fits into the visible area, never above 1 (the width of the view). `area` is the
 * visible area without padding, `size` the page; 1 fills the width with an upright page.
 */
export function fitPageZoom(area: { width: number; height: number }, size: PageSize, rotation: Rotation): number {
  if (!(area.width > 0 && area.height > 0 && size.width > 0 && size.height > 0)) return 1;
  // At zoom 1 the turned page stands as wide as the area and this high
  const heightAtOne = area.width / displayAspectRatio(size, rotation);
  return clampZoom(Math.min(1, area.height / heightAtOne));
}

/** A page number within 1 and `pages`; something that is not a number goes to the first page */
export const clampPage = (page: number, pages: number): number => (Number.isFinite(page) ? Math.min(Math.max(1, Math.round(page)), Math.max(1, pages)) : 1);

/**
 * How far to scroll so that `page` stands at the top of the area. `pageTops` are the top edges of the pages in the
 * scrolling area (`offsetTop`), `margin` the room to leave above it.
 */
export function scrollTopForPage(pageTops: readonly number[], page: number, margin = 0): number {
  const top = pageTops[clampPage(page, pageTops.length) - 1] ?? 0;
  return Math.max(0, top - margin);
}
