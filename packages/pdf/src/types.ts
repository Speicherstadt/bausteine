/*
 * What the reader returns. No imports: the browser part (text-layer.ts) shares these types.
 * All lengths are PDF points (1/72 inch) from the top-left corner of the page as it is displayed, that is after the
 * page's own rotation (/Rotate) and relative to its visible box.
 */

export interface PageSize {
  width: number;
  height: number;
}

export interface PdfInfo {
  /** Number of pages of the document */
  pages: number;
  /** Sizes of the first pages, at most `maxPages` of the reader */
  sizes: PageSize[];
}

/** A JPEG where it is clearly the smaller file (a scan, a photo, a page with a photo on it), a PNG for every other page */
export type ImageType = "image/png" | "image/jpeg";

export interface PageImage {
  /** The image file */
  bytes: Uint8Array;
  /** What `bytes` are, for the `Content-Type` of a response */
  type: ImageType;
  /** Pixels; smaller than requested when the page would exceed `maxPixels` */
  width: number;
  height: number;
}

/** A word and the box around its glyphs */
export interface Word {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Clockwise angle of the writing direction: 0 reads left to right, 90 top to bottom */
export type LineRotation = 0 | 90 | 180 | 270;

/** Words on one line in reading order; table cells next to each other are separate lines. A diagonal line (a watermark) is left out */
export interface Line {
  rotation: LineRotation;
  words: Word[];
}

export interface PageText extends PageSize {
  /** Empty for a scan without a text layer */
  lines: Line[];
  /** With includeDiagonal: text excluded from the selectable lines, in its original case, one space between words */
  diagonalLines?: string[];
  /** The page has more words than `maxWords` of the reader */
  truncated: boolean;
}

/** A box in points from the top-left corner of the page, like a word */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** One place where the searched text stands: a box per line it runs over */
export interface SearchHit {
  /** From 1 */
  page: number;
  boxes: Box[];
}

export interface SearchResult {
  /** In the order of the pages, on a page in reading order */
  hits: SearchHit[];
  /** The search stopped at `maxHits` or at `maxPages`: there may be more */
  truncated: boolean;
}
