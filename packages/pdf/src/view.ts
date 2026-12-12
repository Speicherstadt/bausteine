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
 * `pageTops` are the top edges of the pages in the scrolling area (`offsetTop`), in order.
 */
export function currentPage(pageTops: readonly number[], scrollTop: number, viewportHeight: number): number {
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

/** The middle of what is visible, as a share of the content; `y` is null while the view stands at its top */
export interface ScrollAnchor {
  x: number;
  y: number | null;
}

/**
 * The spot to keep before zoom or rotation change: the middle of what is visible, as a share of the content. A view at
 * its top stays there, so whoever zooms in from the start reads the head of the page.
 */
export function scrollAnchor(box: ScrollBox): ScrollAnchor {
  const share = (offset: number, visible: number, content: number) => (content > 0 ? (offset + visible / 2) / content : 0);
  return {
    x: share(box.scrollLeft, box.clientWidth, box.scrollWidth),
    y: box.scrollTop === 0 ? null : share(box.scrollTop, box.clientHeight, box.scrollHeight),
  };
}

/**
 * Where to scroll after the change, so that the anchor is in the middle again: set `scrollLeft`, and `scrollTop` unless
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
    scrollLeft: anchor.x * box.scrollWidth - box.clientWidth / 2,
    scrollTop: anchor.y === null ? null : anchor.y * box.scrollHeight - box.clientHeight / 2,
  };
}
