/*
 * PNG or JPEG for the image of a page. A PNG keeps text and lines exact and is small where pixels repeat. A scan in
 * colour or grey and a photo have noise in their pixels: there a PNG measured two to ten times the size of a JPEG (A4
 * pages built for the measurement, 300 to 2400 pixels wide). So the JPEG is taken where it is clearly the smaller file.
 * Judged by the two files and not by what the page is made of: both are written and compared. Two shortcuts save
 * writing the second file where the pixels make the outcome likely: a page of text takes twice as long to write as JPEG
 * as it does as PNG, a scan four times as long as PNG as it does as JPEG. They are right for text, scans and photos,
 * not for every page.
 */
import type { ImageType } from "./types.ts";

/** Of 100. At 90 the measured scans were a quarter to a third larger */
export const JPEG_QUALITY = 85;

/** The JPEG is taken when the PNG has at least this many times its size: the PNG is exact, the JPEG is not */
const CLEARLY = 2;
/**
 * Share of pixels that differ from their left neighbour up to which the page counts as text: a PNG, the JPEG is not
 * written. Pages of text and scans in black and white measured there a PNG of at most 1.1 times the JPEG. A scan whose
 * background the scanner made white and that has little text lies there too and stays a PNG, though its JPEG measured
 * a half to a quarter of the size: the share does not tell it from a page of text (2 to 10 % against 3 to 12 %), and
 * writing the JPEG of every page of text as well would take three times as long.
 */
const TEXT = 1 / 8;
/**
 * Share above which the page counts as a picture: a JPEG, the PNG is not written. Scans in colour or grey and photos
 * measured there a PNG of four to ten times the JPEG. Not every page there has a JPEG of half the size: of text of 5 pt
 * in 300 pixels of width and of a scan in black and white with dithered grey the PNG was 1.5 to 1.8 times the JPEG, and
 * of a fine pattern over the whole page (hatching, a raster of dots) the JPEG was the larger file in some widths. In
 * between lie small print, a page with a photo on part of it and a scan with a white background and much text, with a
 * PNG from a third of the JPEG to eight times.
 */
const PICTURE = 2 / 3;
/** A JPEG holds no more pixels a side (libjpeg, JPEG_MAX_DIMENSION in jmorecfg.h): a longer one fails to be written */
const JPEG_MAX_SIDE = 65500;
/** Every eighth row gave the same share as all rows, to within half a percent */
const ROW_STEP = 8;

export interface Bitmap {
  /** Rows of `stride` bytes, `components` bytes per pixel */
  pixels: ArrayLike<number>;
  width: number;
  height: number;
  stride: number;
  components: number;
}

/** Writes the bitmap in one format. Called only for a format that is needed: writing is the slow part */
export interface Writers {
  png: () => Uint8Array;
  jpeg: () => Uint8Array;
}

export interface Encoded {
  bytes: Uint8Array;
  type: ImageType;
}

function differs(pixels: ArrayLike<number>, at: number, components: number): boolean {
  for (let c = 0; c < components; c++) {
    if (pixels[at + c] !== pixels[at + c - components]) return true;
  }
  return false;
}

/** How many pixels differ from their left neighbour, and of how many */
function restless({ pixels, width, height, stride, components }: Bitmap): { differing: number; compared: number } {
  let differing = 0;
  let compared = 0;
  for (let y = 0; y < height; y += ROW_STEP) {
    for (let x = 1; x < width; x++) {
      if (differs(pixels, y * stride + x * components, components)) differing++;
      compared++;
    }
  }
  return { differing, compared };
}

export function encodeImage(bitmap: Bitmap, write: Writers): Encoded {
  const png = (): Encoded => ({ bytes: write.png(), type: "image/png" });
  const jpeg = (): Encoded => ({ bytes: write.jpeg(), type: "image/jpeg" });
  if (Math.max(bitmap.width, bitmap.height) > JPEG_MAX_SIDE) return png();
  const { differing, compared } = restless(bitmap);
  if (differing <= compared * TEXT) return png();
  if (differing > compared * PICTURE) return jpeg();
  const [exact, smaller] = [png(), jpeg()];
  return exact.bytes.byteLength >= smaller.bytes.byteLength * CLEARLY ? smaller : exact;
}
