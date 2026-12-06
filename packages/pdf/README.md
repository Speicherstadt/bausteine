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
const { png, width, height } = await reader.pageImage(source, 1, 1200); // page 1, 1200 px wide
const text = await reader.pageText(source, 1); // { width, height, lines: [{ rotation, words: [{ text, x, y, width, height }] }], truncated }
```

Pages count from 1. All lengths are PDF points from the top-left corner of the page as it is displayed, after the page's
own rotation. A line is what MuPDF reads as one line; table cells next to each other are separate lines. A line that runs
diagonally (a watermark across the page) is left out: its box would cover the lines beneath it. A scan has no lines: OCR
is the app's.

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
| `maxFailures` | 1000 jobs | A page that failed and is asked for again and again; see below |
| `retryTimeoutMs` | 10 min | A `timeout` is tried again after this time: the machine may only have been busy |

The worker keeps the last two documents open. A job that hits the memory limit in a worker that served others before
runs once more in a new worker, with the time limit anew: `memory` means the document exceeds the limit on its own.

The reader remembers jobs that failed and refuses them with the same code, before `load` and without the worker: a
page that hit a limit would hit it again and hold up everyone for that long. `password` and `too-large` count for the
whole document, every other code for the job (the page, for an image its width). `crashed`, `closed` and `busy` say
nothing about the document and are not remembered. The list lives in the process of the app: after a restart each
failure happens once more.

The memory limit needs `/proc` (Linux) or `ps` on the server. Where neither answers, it does not apply and only the
time limit ends a job.

Files that are not PDFs are refused even when they are handed in as one: MuPDF would also open HTML, images and e-books.

### What the app adds

- **Rights before the call**, not inside `load`: the reader does not know who asks, and `load` does not run while the
  worker holds the document.
- **An upper bound for `width`** when it comes from a request, and headers for the image (`Cache-Control: private,
  no-store`, `X-Content-Type-Options: nosniff`).
- **A memory for results**: the reader keeps no image and no text, only what failed. The same page asked for twice
  is rendered twice.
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

## Not in this package

Toolbar, paging, zoom and search belong to the interface of the app. Writing, signing and merging PDFs, and the PDF of
an e-invoice (`@speicherstadt/einvoice`), are other tasks.
