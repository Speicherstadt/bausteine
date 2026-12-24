/*
 * Print from the page images, not from the PDF: the PDF never reaches the browser. The images go into a box of their
 * own at the end of the body; viewer.css hides everything else while printing and sets one image per sheet of paper.
 */
import { create } from "./dom.ts";

export const PRINT_CLASS = "pdf-viewer-print";

/** Sharp enough on paper: an A4 page at 1600 pixels is about 190 dots per inch */
export const PRINT_WIDTH = 1600;

/** Where `print()` neither blocks nor sends `afterprint`, the images stay this long for the dialog */
const DIALOG_TIMEOUT = 60_000;

/** If an image takes longer, the print goes on without it rather than never */
const IMAGE_TIMEOUT = 30_000;

const loaded = (img: HTMLImageElement): Promise<void> =>
  new Promise((resolve) => {
    if (img.complete && img.src !== "") return resolve();
    const done = () => resolve();
    img.addEventListener("load", done, { once: true });
    img.addEventListener("error", done, { once: true });
    setTimeout(done, IMAGE_TIMEOUT);
  });

/**
 * Builds the box, waits for its images, opens the print dialog and takes the box away afterwards. `win.print()`
 * blocks in most browsers until the dialog closes; `afterprint` covers the others, and a minute those that send
 * neither.
 */
export async function printImages(win: Window, urls: string[], alt: (page: number) => string): Promise<void> {
  const doc = win.document;
  const box = create(doc, "div", PRINT_CLASS);
  const images = urls.map((url, index) => {
    const img = create(doc, "img", "");
    img.alt = alt(index + 1);
    img.src = url;
    return img;
  });
  box.append(...images);
  doc.body.append(box);
  try {
    await Promise.all(images.map(loaded));
    const after = new Promise<void>((resolve) => {
      win.addEventListener("afterprint", () => resolve(), { once: true });
      setTimeout(resolve, DIALOG_TIMEOUT);
    });
    win.print();
    await after;
  } finally {
    box.remove();
  }
}
