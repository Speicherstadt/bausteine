/*
 * Entry of the worker process that reader.ts starts: the only place where a PDF from outside is parsed. MuPDF runs as
 * WebAssembly, so a broken or hostile file cannot reach the memory of the app; the process around it gives the time
 * and memory limits that WebAssembly alone does not (reader.ts kills it).
 */
import { Worker } from "node:worker_threads";
import type * as MuPdf from "mupdf";
import { encodeImage, JPEG_QUALITY } from "./image-format.ts";
import { exactSize, imageWidth } from "./image-size.ts";
import { type ImageResult, type InfoResult, MAX_OPEN, type WorkerErrorCode, type WorkerRequest, type WorkerResponse } from "./protocol.ts";
import type { Box, PageText, SearchHit, SearchResult } from "./types.ts";
import { collectLines } from "./words.ts";

type Document = MuPdf.Document;

// Only as the child of a reader. Loaded into an app instead, this file would load MuPDF there and end the app as soon
// as the parent of the app goes (the watch below)
if (!process.send) {
  console.error("@speicherstadt/pdf/worker is the entry of the worker process: createPdfReader starts it");
  process.exit(1);
}

/**
 * MuPDF goes by the content, not by the type it is told (do_recognize_document_stream_and_dir_content in
 * source/fitz/document.c): it would open an HTML page, an image or an e-book as well and run their parsers. So the file
 * must start like a PDF, and what MuPDF made of it must be a PDF. "%PDF-" may stand anywhere in the first 1024 bytes:
 * there viewers accept it (PDF Reference 1.7, Appendix H, implementation note 13), and there MuPDF looks for it
 * (pdf_load_version in source/pdf/pdf-xref.c).
 */
const HEADER_WITHIN = 1024;

// Listen first, load MuPDF second: MuPDF loads its WebAssembly with a top-level await, and a request that arrives
// before a listener exists is lost. A MuPDF that does not load is a fault of the installation, not of a document: the
// worker ends, and the reader reports "crashed" instead of every document as unreadable
const loading = import("mupdf").catch(() => process.exit(1));
const open = new Map<string, Document>();
process.on("message", (request) => {
  void answer(request as WorkerRequest);
});
// Without the app nobody waits for an answer. This also ends a worker whose app was gone before the watch below was up:
// the page the app had sent arrives all the same, and the watch would take the process that adopted this one for the app
process.on("disconnect", () => process.exit());

// The limits are the reader's: when the app is killed or crashes in the middle of a job, nobody is left to end this
// process, and a page that never finishes would go on for ever. MuPDF blocks this thread, so a second one watches
// for the parent to change, which it does when the app is gone. The parent is read here and not in the thread, which
// starts later: was the app gone before this line, the channel is closed and "disconnect" above ends the process
// before MuPDF has loaded
new Worker(`setInterval(() => process.ppid === ${process.ppid} || process.kill(process.pid, "SIGKILL"), 1000);`, { eval: true }).unref();

const failure = (code: WorkerErrorCode): Error => Object.assign(new Error(code), { code });

async function answer(request: WorkerRequest): Promise<void> {
  let response: WorkerResponse;
  try {
    response = { id: request.id, ok: true, result: run(await loading, request) };
  } catch (error) {
    // Whatever MuPDF throws while reading: the file is not readable
    const code = (error as { code?: WorkerErrorCode }).code;
    response = { id: request.id, ok: false, code: code ?? "unreadable" };
  }
  process.send?.(response);
}

function run(mupdf: typeof MuPdf, request: WorkerRequest): InfoResult | ImageResult | PageText | SearchResult {
  const doc = documentFor(mupdf, request);
  if (request.op === "info") return info(doc, request.maxPages);
  if (request.op === "image") return image(mupdf, doc, request);
  if (request.op === "search") return search(doc, request.query, request.maxHits, request.maxPages);
  return text(doc, request.page, request.maxWords, request.includeDiagonal);
}

function documentFor(mupdf: typeof MuPdf, request: WorkerRequest): Document {
  const held = open.get(request.key);
  if (held) {
    // Most recently used last
    open.delete(request.key);
    open.set(request.key, held);
    return held;
  }
  if (request.pdf === undefined) throw failure("missing");
  const bytes = Buffer.from(request.pdf, "base64");
  if (!bytes.subarray(0, HEADER_WITHIN).includes("%PDF-", 0, "latin1")) throw failure("unreadable");
  const doc = mupdf.Document.openDocument(bytes, "application/pdf");
  const refused = !doc.isPDF() ? "unreadable" : doc.needsPassword() ? "password" : undefined;
  if (refused) {
    doc.destroy();
    throw failure(refused);
  }
  open.set(request.key, doc);
  for (const [key, oldest] of open) {
    if (open.size <= MAX_OPEN) break;
    open.delete(key);
    oldest.destroy();
  }
  return doc;
}

/** Pages count from 1, as people and the page labels of a viewer do */
function loadPage(doc: Document, page: number) {
  if (!Number.isInteger(page) || page < 1 || page > doc.countPages()) throw failure("page");
  return doc.loadPage(page - 1);
}

function info(doc: Document, maxPages: number): InfoResult {
  const pages = doc.countPages();
  if (pages < 1) throw failure("unreadable");
  const sizes = [];
  for (let number = 1; number <= Math.min(pages, maxPages); number++) {
    const page = loadPage(doc, number);
    const [x0, y0, x1, y1] = page.getBounds();
    page.destroy();
    sizes.push({ width: x1 - x0, height: y1 - y0 });
  }
  return { pages, sizes };
}

type ImageRequest = Extract<WorkerRequest, { op: "image" }>;

function render(mupdf: typeof MuPdf, page: MuPdf.Page, { target, maxPixels }: ImageRequest): MuPdf.Pixmap {
  const [x0, y0, x1, y1] = page.getBounds();
  const bounds = { width: x1 - x0, height: y1 - y0 };
  if (typeof target === "number") {
    const pixels = imageWidth(bounds, target, maxPixels);
    if (pixels === null) throw failure("unreadable");
    const scale = pixels / bounds.width;
    return page.toPixmap(mupdf.Matrix.scale(scale, scale), mupdf.ColorSpace.DeviceRGB, false, true);
  }
  if (!(bounds.width > 0 && bounds.height > 0 && Number.isFinite(bounds.width + bounds.height))) throw failure("unreadable");
  const { width, height } = exactSize(bounds, target);
  if (!(width * height <= maxPixels)) throw failure("too-large");
  // toPixmap rounds the transformed page outwards. A fixed canvas gives exactly the requested pixels even for a fractional page box.
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, width, height], false);
  try {
    pixmap.clear(255);
    if (target.dpi !== undefined) {
      const dpi = Math.max(1, Math.round(target.dpi));
      pixmap.setResolution(dpi, dpi);
    }
    const sx = width / bounds.width;
    const sy = height / bounds.height;
    const device = new mupdf.DrawDevice(mupdf.Matrix.identity, pixmap);
    try {
      page.run(device, [sx, 0, 0, sy, -x0 * sx, -y0 * sy]);
      device.close();
    } finally {
      device.destroy();
    }
    return pixmap;
  } catch (error) {
    pixmap.destroy();
    throw error;
  }
}

function image(mupdf: typeof MuPdf, doc: Document, request: ImageRequest): ImageResult {
  const page = loadPage(doc, request.page);
  try {
    const pixmap = render(mupdf, page, request);
    try {
      const size = { width: pixmap.getWidth(), height: pixmap.getHeight() };
      const bitmap = { pixels: pixmap.getPixels(), stride: pixmap.getStride(), components: pixmap.getNumberOfComponents(), ...size };
      const { bytes, type } = request.png
        ? { bytes: pixmap.asPNG(), type: "image/png" as const }
        : encodeImage(bitmap, { png: () => pixmap.asPNG(), jpeg: () => pixmap.asJPEG(JPEG_QUALITY, false) });
      return { bytes: Buffer.from(bytes).toString("base64"), type, ...size };
    } finally {
      pixmap.destroy();
    }
  } finally {
    page.destroy();
  }
}

function text(doc: Document, number: number, maxWords: number, includeDiagonal: boolean): PageText {
  const page = loadPage(doc, number);
  try {
    const [x0, y0, x1, y1] = page.getBounds();
    const structured = page.toStructuredText("");
    try {
      const lines = collectLines(maxWords, includeDiagonal);
      structured.walk({
        beginLine: (_bbox, _wmode, direction) => lines.beginLine(direction),
        onChar: (char, _origin, _font, _size, quad) => lines.char(char, quad),
        endLine: () => lines.endLine(),
      });
      return { width: x1 - x0, height: y1 - y0, ...lines.result() };
    } finally {
      structured.destroy();
    }
  } finally {
    page.destroy();
  }
}

/** Options of MuPDF's search, as a list of names */
const SEARCH_OPTIONS = "ignore-case,ignore-diacritics";

/** MuPDF's page.search returns at most this many quads (runSearch in dist/mupdf.js); a page that fills them may have more */
const MUPDF_MAX_QUADS = 500;

/** The box around a quad of MuPDF: corners upper left, upper right, lower left, lower right, in points of the displayed page */
function boxOf(quad: readonly number[]): Box {
  const xs = [quad[0], quad[2], quad[4], quad[6]] as number[];
  const ys = [quad[1], quad[3], quad[5], quad[7]] as number[];
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * Where `query` stands, page by page, as a plain text and not a pattern. Without regard to case and to accents ("apfel"
 * finds "Äpfel"), and across line breaks (fz_search_stext_page in source/fitz/stext-search.c); MuPDF compares case
 * without these options. A hit over two lines has a quad per line.
 */
function search(doc: Document, query: string, maxHits: number, maxPages: number): SearchResult {
  const hits: SearchHit[] = [];
  const pages = doc.countPages();
  let cut = pages > maxPages;
  for (let number = 1; number <= Math.min(pages, maxPages); number++) {
    const page = loadPage(doc, number);
    try {
      const found = page.search(query, SEARCH_OPTIONS);
      if (found.reduce((sum, quads) => sum + quads.length, 0) >= MUPDF_MAX_QUADS) cut = true;
      for (const quads of found) {
        if (hits.length >= maxHits) return { hits, truncated: true };
        hits.push({ page: number, boxes: quads.map(boxOf) });
      }
    } finally {
      page.destroy();
    }
  }
  return { hits, truncated: cut };
}
