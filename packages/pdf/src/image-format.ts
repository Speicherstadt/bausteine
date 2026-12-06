/*
 * PNG or JPEG for the image of a page. A PNG keeps text and lines exact and is small where pixels repeat. A scan in
 * colour or grey and a photo have noise in every pixel: there a PNG measured four to ten times the size of a JPEG and
 * took up to four times as long to write (A4 pages, 600 to 2400 pixels wide). So a page whose pixels are restless
 * becomes a JPEG. Judged by the pixels and not by what the page is made of: a scan in black and white stays a PNG, it
 * is the smaller file there, and a page half covered by a photo becomes a JPEG.
 */
import type { ImageType } from "./types.ts";

/** Of 100. At 90 the measured scans were a quarter to a third larger */
export const JPEG_QUALITY = 85;

/**
 * Share of pixels that differ from their left neighbour above which the page counts as a picture. Measured: text pages
 * and scans in black and white 5 to 19 %, a page half covered by a photo 49 %, scans in colour or grey 66 to 99 %.
 */
const RESTLESS = 1 / 3;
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

function differs(pixels: ArrayLike<number>, at: number, components: number): boolean {
  for (let c = 0; c < components; c++) {
    if (pixels[at + c] !== pixels[at + c - components]) return true;
  }
  return false;
}

export function imageType({ pixels, width, height, stride, components }: Bitmap): ImageType {
  let differing = 0;
  let compared = 0;
  for (let y = 0; y < height; y += ROW_STEP) {
    for (let x = 1; x < width; x++) {
      if (differs(pixels, y * stride + x * components, components)) differing++;
      compared++;
    }
  }
  return differing > compared * RESTLESS ? "image/jpeg" : "image/png";
}
