# @speicherstadt/pdf

Shows a PDF from outside (an upload, a mail attachment, a download) in the app's own interface instead of the browser's
viewer: the server turns pages into images and words with their position, the browser lays the words invisibly over the
image, so text can be selected, copied and clicked. The PDF itself never reaches the browser.

The file is parsed by [MuPDF](https://mupdf.com) as WebAssembly in a worker process, never in the process of the app.
The process is killed when a job exceeds its time or its memory, and of the app's environment it inherits only `PATH`.
One dependency, `mupdf` (AGPL-3.0-or-later).

## Reading on the server

```ts
import { createPdfReader, PdfError } from "@speicherstadt/pdf";

const reader = createPdfReader();
// key identifies the bytes; load is called only when the worker does not hold the document
const source = { key: file.sha256, load: () => store.read(file.sha256) };

const { pages, sizes } = await reader.info(source); // sizes in points, one per page up to maxPages
const { bytes, type, width, height } = await reader.pageImage(source, 1, 1200); // page 1, 1200 px wide, PNG or JPEG
const text = await reader.pageText(source, 1); // { width, height, lines: [{ rotation, words: [{ text, x, y, width, height }] }], truncated }
```

Pages count from 1. All lengths are PDF points from the top-left corner of the page as it is displayed, after the page's
own rotation. A line is what MuPDF reads as one line; table cells next to each other are separate lines. A line that runs
diagonally (a watermark across the page) is left out: its box would cover the lines beneath it. A scan has no lines: OCR
is the app's.

The image of a page is a PNG, or a JPEG where that is clearly the smaller file (a scan, a photo, a page with a photo on
it): `type` says which, as `image/png` or `image/jpeg`. A PNG is exact, so the reader writes both and takes the JPEG
only when the PNG has at least twice its size. Measured at 300 to 2400 pixels of width: of a scan in colour or grey the
PNG had two to ten times the size of the JPEG (less where a scan of low resolution is enlarged), of a page of text
mostly less than the JPEG and at most 1.7 times. Two shortcuts save writing the second file, by the share of pixels that
differ from their left neighbour: above two thirds the page counts as a picture and becomes a JPEG, up to an eighth it
counts as text and stays a PNG. They are right for scans, photos and text, not for every page: a scan with a white
background and little text stays a PNG though its JPEG would be a half to a quarter of the size, and a fine pattern over
the whole page can become a JPEG that is larger than its PNG. A picture with more than 65,500 pixels a side is a PNG:
the JPEG writer (libjpeg) takes no more. The same page can be a JPEG in one width and a PNG in another: keep `type` with
each image.

A failed call rejects with a `PdfError`. Its `message` is fixed and never quotes the document; `code` says what to tell
the user:

| `code` | Meaning |
|---|---|
| `unreadable` | Not a PDF, or damaged beyond repair |
| `password` | Encrypted with a password |
| `page` | The document has no such page |
| `too-large` | More bytes than `maxBytes` |
| `timeout`, `memory` | The job hit a limit and the worker was killed |
| `crashed` | The worker ended or could not be started |
| `closed` | `close()` was called before the job finished |
| `busy` | Too many jobs wait already; the next try can succeed |

Two exceptions: what `load` throws is passed on as it is, and a `width` below 1 is a `RangeError`.

### Limits

| Option | Default | Against |
|---|---|---|
| `timeoutMs` | 20 s per job | A page that renders forever |
| `maxMemoryBytes` | 512 MiB resident | A document that unpacks to gigabytes |
| `maxBytes` | 64 MiB | A huge file |
| `maxPixels` | 16 million per image | A page of 5 × 5 metres, a huge `width`; the image gets smaller instead |
| `maxPages` | 200 sizes from `info` | A document of a million pages |
| `maxWords` | 20,000 per page | A page of nothing but words; `truncated` says so |
| `idleMs` | 60 s | The worker ends without work and frees its memory |
| `maxWaiting` | 100 jobs | More jobs than one worker gets through: one more than may wait is refused with `busy` |

The worker keeps the last two documents open. A job that hits the memory limit in a worker that served others before
runs once more in a new worker, with the time limit anew: `memory` means the document exceeds the limit on its own.

The memory limit needs `/proc` (Linux) or `ps` on the server. Where neither answers, it does not apply and only the
time limit ends a job. The reader looks at the memory every 100 ms: a job can pass the limit for a moment before the
worker is killed or replaced, measured up to 750 MiB at the default of 512 MiB. Leave the server that room.

Files that are not PDFs are refused even when they are handed in as one: MuPDF would also open HTML, images and e-books.

### What the app adds

- **Rights before the call**, not inside `load`: the reader does not know who asks, and `load` does not run while the
  worker holds the document.
- **An upper bound for `width`** when it comes from a request, and headers for the image (`Content-Type` from `type`,
  `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`).
- **A memory for results and failures**: the reader keeps none. A page that hit a limit will hit it again, and how
  long to remember that belongs with the images and texts the app keeps anyway, under its own keys and for as long as
  it sees fit.
- **A bound per user**: jobs run one after the other in one worker, and a page that runs into the time limit holds up
  all behind it for that long. `maxWaiting` bounds how many wait in all; how many of one user may wait is the app's to
  say, it knows who asks.
- **An answer to `busy`** that lets the user try again, such as status 503: it is not a fault of the document.
- **`reader.close()`** when the app ends: it rejects what is still waiting. The worker itself does not keep the app from
  ending, only a running job does, and without the app the worker ends by itself, within a second also when the app
  was killed in the middle of a job.
- **`/bin/sh`** on the server: the worker is started through it (to switch off core dumps). An image without a shell
  cannot read PDFs, and neither can Windows.

A server that is bundled into one file has no `worker.ts` next to it. Give the worker its own entry and name it:

```ts
// pdf-worker.ts, built as its own file; `mupdf` stays external, it loads its .wasm from its own folder
import "@speicherstadt/pdf/worker";
```

```ts
const reader = createPdfReader({ workerCommand: [process.execPath, "/app/pdf-worker.js"] });
```

With Bun, `mupdf` must be installed where the worker finds it, or the worker started with `--no-install`: where no
`node_modules` folder exists at all, Bun fetches a missing package from the registry at the moment it is imported.

## Text layer in the browser

```ts
import { createTextLayer } from "@speicherstadt/pdf/text-layer";

const layer = createTextLayer(text); // the result of reader.pageText, as JSON from the server
pageBox.append(layer.element); // pageBox holds the page image
layer.element.addEventListener("click", (event) => {
  const word = layer.wordAt(event.target); // { text, x, y, width, height } or null
});
```

Plain DOM without a framework: in React and Solid, append `layer.element` in an effect and remove it with the page. The
box around image and layer needs the proportions of the page; the selection gets its colour from the app:

```css
.page { position: relative; aspect-ratio: 595 / 842; } /* width / height of the page */
.page img { display: block; width: 100%; height: 100%; }
.pdf-text-layer ::selection { color: transparent; background: rgb(0 0 255 / 0.25); }
```

The selection is translucent so the text of the image shows through, and a fixed blue as in pdf.js
(`web/text_layer_builder.css`): the system colour `Highlight` is so pale on macOS that nothing of it is left at that
strength.

The layer is sized in container units, so it follows the box through zoom and CSS rotation without being built again.
Text from the PDF is set as text only, never as markup. Styles are set one property at a time through the style object
of each element, without `style` attributes and without `cssText`: a
[Content Security Policy](https://www.w3.org/TR/CSP3/#directive-style-src) without `'unsafe-inline'` and
`'unsafe-eval'` in `style-src` lets them pass.

A copy reads like the page: every line ends with a line break, and lines that go on in the same row, like the cells of
a table, are joined with a space. With forced colours (Windows contrast themes) the text stays transparent
(`forced-color-adjust: none`); the browser would otherwise paint it over the image.

## Zoom, rotation and paging in the browser

The numbers behind a toolbar over the pages, without DOM and without a framework. Buttons, labels and styles stay the
app's.

```ts
import { currentPage, imageDisplayWidth, nextZoom, rotateClockwise, scrollAnchor, scrollToAnchor, ZOOM_STEPS } from "@speicherstadt/pdf/view";

nextZoom(1, 1); // 1.25; ZOOM_STEPS go from 0.5 to 4, 1 fills the width of the view; at an end the zoom stays
rotateClockwise(270); // 0; only the view turns
imageDisplayWidth(800, size, 90); // width of the page's image before the CSS rotation, for `sizes`
currentPage(pageTops, area.scrollTop, area.clientHeight); // "page 2 of 12" while scrolling

// Before zoom or rotation change, and again once the new layout stands (in React: useLayoutEffect)
const anchor = scrollAnchor(area);
const { scrollLeft, scrollTop } = scrollToAnchor(anchor, area);
area.scrollLeft = scrollLeft;
if (scrollTop !== null) area.scrollTop = scrollTop; // null: the view was at its top and stays there
```

Zoom and rotation keep the middle of what is visible in place; a view at its top stays at the top, so whoever zooms in
from the start reads the head of the page. `offeredWidth(widths, wanted)` picks the image width to load among those
the server offers. `displayAspectRatio(size, rotation)` gives the `aspect-ratio` of the box around a turned page.

## Not in this package

The toolbar itself and search belong to the interface of the app. Writing, signing and merging PDFs, and the PDF of
an e-invoice (`@speicherstadt/einvoice`), are other tasks.
