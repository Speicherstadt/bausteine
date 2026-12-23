# @speicherstadt/pdf

Shows a PDF from outside (an upload, a mail attachment, a download) in the app's own interface instead of the browser's
viewer: the server turns pages into images and words with their position, the browser lays the words invisibly over the
image, so text can be selected, copied and clicked. The PDF itself never reaches the browser. For the browser there is a
complete viewer with toolbar (paging, zoom, rotate, search, download, print), or its parts one by one.

The file is parsed by [MuPDF](https://mupdf.com) as WebAssembly in a worker process, never in the process of the app.
The process is killed when a job exceeds its time or its memory, and of the app's environment it inherits only `PATH`.
One dependency, `mupdf` (AGPL-3.0-or-later).

## Reading on the server

```ts
import { createPdfReader } from "@speicherstadt/pdf";

const reader = createPdfReader();
// key identifies the bytes; load is called only when the worker does not hold the document
const source = { key: file.sha256, load: () => store.read(file.sha256) };

const { pages, sizes } = await reader.info(source); // sizes in points, one per page up to maxPages
const { bytes, type, width, height } = await reader.pageImage(source, 1, 1200); // page 1, 1200 px wide, PNG or JPEG
const text = await reader.pageText(source, 1); // { width, height, lines: [{ rotation, words: [{ text, x, y, width, height }] }], truncated }
const found = await reader.search(source, "total"); // { hits: [{ page, boxes: [{ x, y, width, height }] }], truncated }
```

Use `const total = await reader.pageCount(source)` when you only need the number of pages, for example to read
text from the first five. It counts the whole document without loading individual pages. For a preview,
`info(source)` gives the same total and measures up to `maxPages` pages in the same call.

Pages count from 1. All lengths are PDF points from the top-left corner of the page as displayed after rotation.
MuPDF decides where lines end. It usually reports neighbouring table cells as separate lines. A scan has no
lines. OCR is up to the app.

Lines within 20° of horizontal or vertical stay in `lines`. Steeper deviations are treated as diagonal:
a watermark's box would cover the selectable text beneath it. To check a name or stamp at any angle, read both
`lines` and `diagonalLines`:

```ts
const page = await reader.pageText(source, 1, { includeDiagonal: true });
```

With this option, `page.diagonalLines` contains one string per diagonal line in the original case, with one space
between words. A stamp at 15° appears in `lines`, one at 45° in `diagonalLines`. Both share the page's `maxWords`
limit. Check `page.truncated` before treating a missing word as absent.

### Reading order

```ts
import { tableRows, textColumns } from "@speicherstadt/pdf";

const { rows } = tableRows(page);
const amounts = rows.map(row => row.cells.find(cell => cell.column === 2)?.line);
const { columns } = textColumns(page);
const byColumn = columns.flatMap(column => column.lines);
```

Use `tableRows` to read across a table and `textColumns` to read down each column. Each cell has the original
`line` and a zero-based `column`. Empty cells are absent, so a row can have columns 0 and 2.

Column numbers restart in each block. Use `readingBlocks` to keep the rows and columns of each table together
or to check a multi-line name in one column of an address above a table.

```ts
import { readingBlocks } from "@speicherstadt/pdf";

const { blocks } = readingBlocks(page);
const byBlock = blocks.map(({ columns }) =>
  columns.map(({ lines }) => lines.map(line => line.words.map(word => word.text).join(" ")).join("\n"))
);
```

All three helpers preserve the original lines and word boxes, page size, `truncated` and any `diagonalLines`.
Writing directions appear in the order first encountered. Within each direction, extra space between rows and
lines spanning several cells can separate blocks. Each block groups columns by overlapping text or starts
within four points. A final line aligned with the column above can stay with it when a narrower grid follows
after a little extra space.

At uniform spacing or with smaller type below, two rows on each side must confirm a grid change.
The reader compares left edges, right edges and centres. When the table header and the widest
row above have the same number of cells, their alignment distinguishes the two grids.
A letterhead can have more cells, for example when the page label and number are separate.
In that case two adjacent cells below must fall in one earlier column and both start before
its text ends. A value in the gap to the right can fill a previously empty column. This keeps
the balance in place on a statement where the date appears only once per day.

One column can continue after the others end. Above a table in smaller type, it can also change
alignment, as with a centred postcode below a left-aligned street. If that postcode lines up with a
table label, the two preceding rows can still show where the address ends. The first data row may
have empty cells.

A single line at uniform spacing that spans two or more cells in the row directly below could end a
column or head the next table. `readingBlocks` keeps that line separate. If the line overlaps exactly
one cell in the row directly above and aligns with it, the preceding multi-column block also offers
a `continuedColumn`.
It contains the original lines of the column followed by the ambiguous line. For a phrase search, try
both readings. For ordinary text output, use just `columns` so the line appears once.

```ts
const candidates = blocks.flatMap(({ columns, continuedColumn }) =>
  continuedColumn ? [...columns, continuedColumn] : columns
);
```

#### One table with a shared header

When several blocks belong to the same table, pass their rows and a complete header to `alignTableRows`.
Here the first row labels the page's only table.

```ts
import { alignTableRows, tableRows } from "@speicherstadt/pdf";

const [header, ...data] = tableRows(page).rows;
const aligned = header ? alignTableRows(data, header) : [];
const amounts = aligned.map(row => row.cells.find(cell => cell.column === 4)?.line);
```

Choose one header cell per column in reading order. Its start marks the column in the writing direction.
The grid allows up to four points of header indent, capped at half the distance between adjacent starts.
Use rows in the same page coordinates. Fragments in one cell join in reading order with their original word
boxes. Empty columns keep their numbers. Rows with a different rotation or an empty reference stay unchanged.
For a label indented further than four points, try `alignTableRows(data, header, { matchByOverlap: true })`.
This compares the full extent of each cell in the writing direction with the label text. If exactly one
label overlaps, the cell belongs to that column. Touching edges do not count. With zero or multiple matches
the usual start-based rule applies. Keep block-local columns for unrelated tables.

### Image size and format

```ts
const preview = await reader.pageImage(source, 1, { longestEdge: 160, format: "png" });
const print = await reader.pageImage(source, 1, { dpi: 200, format: "png" });
```

Choose exactly one of `width` or `longestEdge` in whole pixels, or `dpi` in dots per inch. All must be positive.
The worker uses the displayed page after rotation and rounds each side independently to the nearest pixel, with a
minimum of one. A 595 × 842 point page at 200 dpi gives 1653 × 2339 pixels. An exact request above `maxPixels`
fails with `too-large`. Passing a number as the third argument keeps the original width mode, which can scale down.

`format: "png"` writes the pixels directly to PNG. The default `"auto"` favours lossless PNG for text and
estimates when JPEG will save space on scans and photos. The same page can yield different formats at different
widths. Keep `type` with each image for the HTTP `Content-Type`.

### Cancelling a job

```ts
const signal = AbortSignal.timeout(5000);
const info = await reader.info(source, { signal });
const image = await reader.pageImage(source, 1, { width: 800, signal });
```

`pageCount`, `info`, `pageImage`, `pageText` and `search` accept an optional `signal` in their options. Aborting it releases
the waiting place immediately. If MuPDF is already working on that job, the reader stops the worker and starts
a fresh one for the next job. Other jobs keep their order. A pending `load` may still finish and its result is
ignored. To stop the underlying I/O as well, pass the same signal to the operation inside `load`.

### Errors and search

Use `isPdfError(error)` when two bundles share a reader. Each copy of the package has its own `PdfError`
constructor, so `instanceof` only works with the copy that created the error.

```ts
import { isPdfError } from "@speicherstadt/pdf";

try {
  await reader.pageCount(source);
} catch (error) {
  if (!isPdfError(error)) throw error;
  console.warn(error.code);
}
```

The check recognises the original error object across copies that provide this helper and share the same
`globalThis`. It rejects serialised or cloned errors and unrelated errors with the same name and code.
A reader error has a fixed message that never quotes the document. Use its code to decide how to respond.

| `code` | Meaning |
|---|---|
| `unreadable` | Not a PDF, or damaged beyond repair |
| `password` | Encrypted with a password |
| `page` | The document has no such page |
| `too-large` | More bytes than `maxBytes` or an exact image larger than `maxPixels` |
| `timeout`, `memory` | The job hit a limit and the worker was killed |
| `crashed` | The worker ended or could not be started |
| `aborted` | The signal cancelled this call. The error omits the signal’s reason. |
| `closed` | `close()` was called before the job finished |
| `busy` | Too many jobs wait already; the next try can succeed |

Errors thrown by `load` pass through unchanged. Invalid image options, a numeric width below one pixel or a
search query other than a string of at most 256 characters cause a `RangeError`.

`search` finds the text without regard to case and accents (`apfel` finds `Äpfel`), across the end of a line, with one
box per line it runs over. The text is plain text, not a pattern; runs of spaces count as one. A text without a letter
or digit finds nothing and does not load the document. It searches the first `maxPages` pages and stops at `maxHits`
matches; `truncated` says that there may be more.

### Limits

| Option | Default | Against |
|---|---|---|
| `timeoutMs` | 20 s per job | A page that renders forever |
| `maxMemoryBytes` | 512 MiB resident | A document that unpacks to gigabytes |
| `maxBytes` | 64 MiB | A huge file |
| `maxPixels` | 16 million per image | Very large pages or requests. See [Image size and format](#image-size-and-format). |
| `maxPages` | 200 sizes from `info` | A document of a million pages |
| `maxWords` | 20,000 per page | A page of nothing but words; `truncated` says so |
| `maxHits` | 1,000 per search | A search for a word on every line of a long document |
| `idleMs` | 60 s | The worker ends without work and frees its memory |
| `maxWaiting` | 100 jobs | More jobs than one worker gets through: one more than may wait is refused with `busy` |

The worker keeps the last two documents open. A document can break MuPDF for all that come after it, so a worker in
which a job failed is replaced, which takes about a tenth of a second. If it had served others before, the job runs once
more in a new worker, with the time limit anew: only a document that fails there as well is refused. `crashed` is
reported at once, without a second try. A broken worker that still gives a wrong result without an error is not noticed.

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
  all behind it for that long, twice that when it gets its second try. `maxWaiting` bounds how many wait in all; how many of one user may wait is the app's to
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

## Viewer in the browser

```ts
import { createPdfViewer } from "@speicherstadt/pdf/viewer";
import "@speicherstadt/pdf/viewer.css";

const viewer = createPdfViewer(element, {
  source: {
    info: () => fetch(`/documents/${id}/pages`).then((r) => r.json()), // the result of reader.info
    imageUrl: (page, width) => `/documents/${id}/pages/${page}?width=${width}`, // reader.pageImage
    imageWidths: [600, 1000, 1600, 2400], // the widths the route allows
    text: (page) => fetch(`/documents/${id}/pages/${page}/text`).then((r) => r.json()), // reader.pageText; optional
    search: (query) => fetch(`/documents/${id}/search?q=${encodeURIComponent(query)}`).then((r) => r.json()), // optional
  },
  labels: { pageCount: (n) => `von ${n}`, zoomIn: "Vergrößern" /* … */ }, // missing words are English
  download: { url: `/documents/${id}/file`, filename: "invoice.pdf" }, // for the card and "download"; optional
  toolbar: ["pages", "zoom", "fit", "rotate", "search", "print", "download"], // the default; false for none; optional
  describeError: (error) => ({ message: "…", retry: false, download: true }), // when info fails; optional
  onError: (error) => log(error), // errors of text, search and print; optional
  onWordClick: (word, page) => {}, // optional, not called for the click that ends a text selection
  pageOverlay: (page, layer, size) => {}, // the app's own layer on each page, size in points; may return a cleanup; optional
});

viewer.goToPage(3);
viewer.search("total");
viewer.setMarks([{ page: 1, boxes: [box] }]); // the app's own marks, for example where a value was found
viewer.show({ page: 1, boxes: [box] }); // scrolls its first box into the middle, or to its page without one
// also setZoom(1.5), fitPage(), rotate(), nextMatch(1), print() and state() for page, pages, zoom, rotation, search, printing
const stop = viewer.subscribe((state) => {}); // now and on every change
const toolbar = viewer.createToolbar(["pages", "spacer", "zoom", ownButton]); // { element, destroy }, for the app to place
viewer.destroy(); // when the element goes; in React in the cleanup of an effect
```

Plain DOM without a framework, so React and Solid apps mount it alike. The element needs a height; the pages scroll
inside it. The zoom gestures (below) zoom the pages instead of the whole page.

The toolbar is built from parts in the order the app lists them in `toolbar`:

- `"pages"`: the page as a field to type into (Enter jumps), previous and next page; left out for a single page.
- `"zoom"`: zoom out, the zoom in percent (a click fits the width), zoom in.
- `"fit"`: fit page. `"rotate"`: rotate.
- `"search"`: the field with the number of matches and previous and next match (Enter again goes on, Shift+Enter back);
  only with `source.search`.
- `"print"`, and `"download"`: only with `download`.
- `"spacer"`: grows, so the parts after it stand at the right end.
- An element of the app's own, such as opening the file in a tab of its own: it stands as it is, also while there are
  no pages. In React, render it into an element of the app and pass that.

While there are no pages (loading, or the card with the reason instead of them) the toolbar shows only the download and
the app's own parts. Without `toolbar` it has all built-in ones; `toolbar: false` builds none. An app that wants the
toolbar elsewhere, for example above a row of its own over the pages, gives `toolbar: false` and puts
`viewer.createToolbar(items)` where it wants; that toolbar follows the viewer until its `destroy` or the viewer's.
An app that builds controls of its own uses the methods and `subscribe`.

The toolbar measures its own width and below 30rem lays itself out narrow, without a size container (Chromium leaves
out fields in some) and without an option. Narrow it stays one row: the paging without arrows, its field reading like
text („1 of 2“) until it is pointed at, no fit page (the pages scroll, the field jumps, a narrow column fills its
width anyway), the search as a button, and what then does not fit goes, from the end of the app's list, behind a button
„More“ (`labels.more`) at the end, which opens it below the row; Escape and a click outside close it. A spacer gives
its room first; the search stays in the row and, opened, takes a row of its own (Escape in the empty field closes it).
Put the most important parts first. When an app button in the row changes size, the toolbar makes room for it or
brings parts back from „More“, even if the toolbar itself stays the same width.

Every page stands as a box of its size from the start, so the scroll bar and paging are right at once; image and text
of a page load when it comes within 400 pixels of the visible area. The viewer shows at most `maxPages` pages
(default 5,000): `info` counts every page of the file, and an empty page costs a PDF from outside a few bytes. The
image is chosen from `imageWidths` by `srcset` for the width it stands at; after a zoom only the pages near the visible
area load a new width, the others when they come near. A page whose image fails shows a message with a new attempt.
When `info` fails, the viewer shows the reason from `describeError` and a new attempt, or the download where a new
attempt cannot help; `download: false` leaves it out, for a file that is gone.
Errors of text, search and print go to `onError`.

`setMarks` draws boxes without words. For more, such as a numbered label at each found value that leads to its field
and stands out on hover, `pageOverlay` hands the app an empty layer on each page once the pages are built: over the
text and the marks, in the sheet that turns. What the app places in it in percent of the page turns and zooms with the
page; in React, `createPortal` into the layer. The layer lets clicks through to the text, so elements that take clicks
need `pointer-events: auto`. The page cuts off what reaches over its edge, so labels belong inside it; `size`
(the page in points, like the boxes) helps to place them. A function it returns is called when the viewer goes.

Print takes the page images at the smallest of `imageWidths` from 1600 pixels on (about 190 dpi on A4), or the largest,
into a box at the end of the body, opens the print dialog and removes the box again; `viewer.css` hides everything else
while printing. The download is a link with `download`; only `http:`, `https:` and `blob:` addresses get one.

Buttons that have nothing to do (previous on the first page) stay in the tab order with `aria-disabled`. Each button
has a name and a tooltip with the same words, the scrolling area takes the focus, and the number of matches is
announced. A button that goes away with its click (a new attempt) leaves the focus in the area.

The app styles the viewer through variables on `.pdf-viewer` (they reach the toolbar in it), or on a
`.pdf-viewer-toolbar` it put elsewhere; the inner classes are no interface. Besides the colours there are
`--pdf-viewer-gap`, `--pdf-viewer-toolbar-gap` (between the parts of the toolbar), `--pdf-viewer-radius`,
`--pdf-viewer-button-size` (an icon button is as wide as high), `--pdf-viewer-icon-size` and `--pdf-viewer-muted` (quieter
text, as „of 3“). Without them the viewer takes the colours around (`currentColor`, `Canvas`, `Highlight`)
and the marks and selection the values shown here; for example:

```css
.pdf-viewer {
  --pdf-viewer-focus: #2563eb;
  --pdf-viewer-surface: white; /* fields */
  --pdf-viewer-backdrop: #f4f4f5; /* behind the pages */
  --pdf-viewer-border: #d4d4d8;
  --pdf-viewer-hover: #f4f4f5;
  --pdf-highlight: rgb(255 200 0 / 0.35); /* matches and marks */
  --pdf-highlight-current: rgb(255 120 0 / 0.5);
  --pdf-highlight-current-outline: rgb(200 80 0);
  --pdf-selection: rgb(0 0 255 / 0.25);
}
```

Like the text layer, the viewer sets text as text and styles one property at a time: it runs under a Content Security
Policy without `'unsafe-inline'` in `style-src`, with `viewer.css` served as a file.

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

## Marks in the browser

```ts
import { createHighlightLayer } from "@speicherstadt/pdf/highlight-layer";

const marks = createHighlightLayer(size, [{ boxes: hit.boxes, current: true }]); // size of the page in points
pageBox.append(marks.element); // after the text layer
marks.set([]); // replaces the marks
marks.current()?.scrollIntoView({ block: "center" });
```

A box per line, in percent of the page, so the marks follow the image through zoom and rotation. Clicks go through to
the text layer. Only finite numbers reach the style, cut to the page. The colours come from `.pdf-highlight` and
`.pdf-highlight-current` (in `viewer.css`, or the app's own stylesheet).

## Zoom gestures in the browser

```ts
import { attachZoomGestures } from "@speicherstadt/pdf/gestures";

const detach = attachZoomGestures(area, { zoom: () => zoom, onZoom: (next, at) => setZoom(next, at) });
```

Ctrl or Cmd with the wheel (a pinch on the trackpad arrives the same way), two fingers, Safari's gesture events, and
Ctrl or Cmd with plus, minus and 0 while the focus is in `area`. `at` is the point between the fingers or under the
pointer, relative to `area`; pass it to `scrollAnchor` to keep that point in place. Without it, the browser would zoom
the whole page.

## Zoom, rotation and paging in the browser

The numbers behind a toolbar over the pages, without DOM and without a framework.

```ts
import { clampPage, currentPage, fitPageZoom, imageDisplayWidth, nextZoom, rotateClockwise, scrollAnchor, scrollToAnchor, scrollTopForPage, ZOOM_STEPS } from "@speicherstadt/pdf/view";

nextZoom(1, 1); // 1.25; ZOOM_STEPS go from 0.5 (MIN_ZOOM) to 4 (MAX_ZOOM), 1 fills the width of the view; at an end the zoom stays
rotateClockwise(270); // 0; only the view turns
imageDisplayWidth(800, size, 90); // width of the page's image before the CSS rotation, for `sizes`
currentPage(pageTops, area.scrollTop, area.clientHeight, area.scrollHeight); // "page 2 of 12" while scrolling
fitPageZoom({ width, height }, size, rotation); // the zoom at which the whole page fits, at most 1
area.scrollTop = scrollTopForPage(pageTops, clampPage(typed, pages), 8); // jump to a page

// Before zoom or rotation change, and again once the new layout stands (in React: useLayoutEffect)
const anchor = scrollAnchor(area); // or scrollAnchor(area, at) for the point under the pointer
const { scrollLeft, scrollTop } = scrollToAnchor(anchor, area);
area.scrollLeft = scrollLeft;
if (scrollTop !== null) area.scrollTop = scrollTop; // null: the view was at its top and stays there
```

Zoom and rotation keep the middle of what is visible in place, or the point `at`; without `at`, a view at its top stays
at the top, so whoever zooms in from the start reads the head of the page. `currentPage` is the first page at the top and, with
`scrollHeight`, the last page at the bottom, also when the pages are too small to reach the middle.
`offeredWidth(widths, wanted)` picks the image width to load among those the server offers.
`displayAspectRatio(size, rotation)` gives the `aspect-ratio` of the box around a turned page.

## Not in this package

The routes that serve pages, text and search, with the rights of the user, belong to the app; so does OCR for scans.
Writing, signing and merging PDFs, and the PDF of an e-invoice (`@speicherstadt/einvoice`), are other tasks.
