/*
 * Reads PDFs from outside (uploads, mail attachments, downloads) without parsing them in the process of the app.
 * A worker process (worker.ts) runs MuPDF as WebAssembly and is killed when a job exceeds its time or the process its
 * memory: a file that renders forever or eats memory costs one job, not the server. One warm process, jobs one after
 * the other, hard kill, restart with the next job. A process and not a worker thread: a thread that eats memory takes
 * the server with it. Only so many jobs may wait behind the running one (`maxWaiting`).
 */
import type { ChildProcess } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { imageTarget, type PageImageOptions } from "./image-size.ts";
import { type ImageResult, type InfoResult, type Job, MAX_OPEN, type WorkerRequest, type WorkerResponse } from "./protocol.ts";
import type { PageImage, PageText, PdfInfo, SearchResult } from "./types.ts";
import { residentBytes, spawnWorker, watchWorker } from "./worker-process.ts";

export type PdfErrorCode = "unreadable" | "password" | "page" | "too-large" | "timeout" | "memory" | "crashed" | "closed" | "aborted" | "busy";

const MESSAGES: Record<PdfErrorCode, string> = {
  unreadable: "The PDF could not be read",
  password: "The PDF is protected by a password",
  page: "The PDF has no such page",
  "too-large": "The PDF is larger than the reader accepts",
  timeout: "Reading the PDF exceeded the time limit",
  memory: "Reading the PDF exceeded the memory limit",
  crashed: "The PDF worker ended unexpectedly",
  closed: "The PDF reader was closed",
  aborted: "The PDF job was aborted",
  busy: "The PDF reader has too many jobs waiting",
};

// Bundles can share a reader without sharing its constructor. Keep only weak references
// and never inspect properties of arbitrary errors thrown by a source's load function.
const ERRORS = Symbol.for("@speicherstadt/pdf.errors");
const shared = globalThis as { [ERRORS]?: WeakSet<object> };
shared[ERRORS] ??= new WeakSet<object>();
const errors = shared[ERRORS];

/** Recognise errors created by any copy of this module in the same realm. */
export function isPdfError(error: unknown): error is PdfError {
  return typeof error === "object" && error !== null && errors.has(error);
}

/** The message never quotes the document. Use the code to decide what to tell the user. */
export class PdfError extends Error {
  readonly code: PdfErrorCode;
  constructor(code: PdfErrorCode) {
    super(MESSAGES[code]);
    this.name = "PdfError";
    this.code = code;
    errors.add(this);
  }
}

export interface PdfSource {
  /** Identifies the bytes, for example their SHA-256: the worker keeps the last documents open under this key */
  key: string;
  /** Called only when the worker does not hold the document */
  load: () => Promise<Uint8Array> | Uint8Array;
}

export interface PdfReaderOptions {
  /** Per job; the worker is killed when a job takes longer. Default 20 s */
  timeoutMs?: number;
  /** The worker ends after this time without a job and frees its memory. Default 60 s */
  idleMs?: number;
  /** Resident memory of the worker; it is killed above. Default 512 MiB */
  maxMemoryBytes?: number;
  /** Largest PDF passed to the worker. Default 64 MiB */
  maxBytes?: number;
  /** Largest page image, width × height; exact sizes above it are refused, numeric widths scaled down. Default 16 million */
  maxPixels?: number;
  /** `info` returns the sizes of this many pages. Default 200 */
  maxPages?: number;
  /** `pageText` returns this many words per page. Default 20,000 */
  maxWords?: number;
  /** `search` returns this many hits and stops there. Default 1,000 */
  maxHits?: number;
  /** Jobs that may wait behind the running one; one more is refused with `busy`. Default 100 */
  maxWaiting?: number;
  /** Starts the worker; default is this runtime with worker.ts of this package. An app that bundles its server names its own copy */
  workerCommand?: readonly string[];
}

export interface JobOptions {
  /** Stop this call only, including while it waits for the worker. */
  signal?: AbortSignal;
}

export interface PdfReader {
  /** Total number of pages, without loading any page to measure it. */
  pageCount: (source: PdfSource, options?: JobOptions) => Promise<number>;
  info: (source: PdfSource, options?: JobOptions) => Promise<PdfInfo>;
  /** Page numbers start at 1. A number requests the width in pixels. */
  pageImage: (source: PdfSource, page: number, size: number | PageImageOptions) => Promise<PageImage>;
  /** Request diagonal lines separately when checking text that may be printed at an angle. */
  pageText: (source: PdfSource, page: number, options?: JobOptions & { includeDiagonal?: boolean }) => Promise<PageText>;
  /**
   * Where `query` stands in the first `maxPages` pages, without regard to case and across line breaks. Up to 256
   * characters; one without a letter or digit finds nothing and costs no job
   */
  search: (source: PdfSource, query: string, options?: JobOptions) => Promise<SearchResult>;
  /** Ends the worker and rejects what is waiting; a later call starts a new worker */
  close: () => void;
}

const MIB = 1024 * 1024;
// Not `new URL("./worker.ts", import.meta.url)`: bundlers take that form as an asset to copy
const WORKER_PATH = join(dirname(fileURLToPath(import.meta.url)), "worker.ts");

type Result = InfoResult | ImageResult | PageText | SearchResult;

interface Pending extends JobOptions {
  job: Job;
  source: PdfSource;
  resolve: (result: Result) => void;
  reject: (error: Error) => void;
}

interface Running extends Pending {
  id: number;
  /** The worker answered "missing" and got the document again */
  resent: boolean;
  /** The worker was started for this job: nothing in it comes from another document */
  alone: boolean;
  /** The worker that has the job; none while the document is still being loaded */
  sentTo: ChildProcess | undefined;
  stopWatching: () => void;
}

interface State {
  readonly limits: Required<Pick<PdfReaderOptions, "timeoutMs" | "idleMs" | "maxMemoryBytes" | "maxBytes" | "workerCommand">>;
  readonly queue: Pending[];
  /** How many may wait in `queue` behind the running job */
  readonly maxWaiting: number;
  worker: ChildProcess | undefined;
  running: Running | undefined;
  idleTimer: NodeJS.Timeout | undefined;
  nextId: number;
  /** Documents the worker presumably holds, the one used last at the end; its answer "missing" corrects a wrong guess */
  held: Set<string>;
}

/** The worker has the document now and has dropped the oldest ones for it (MAX_OPEN) */
function hold(state: State, key: string): void {
  state.held.delete(key);
  state.held.add(key);
  for (const oldest of state.held) {
    if (state.held.size <= MAX_OPEN) break;
    state.held.delete(oldest);
  }
}

function stop(state: State): void {
  state.worker?.kill("SIGKILL");
  state.worker = undefined;
  state.held = new Set();
}

/** Settles the running job and starts the next. A job that is no longer the running one was settled before */
function finish(state: State, job: Running, settle: (job: Running) => void): void {
  if (state.running !== job) return;
  state.running = undefined;
  job.stopWatching();
  settle(job);
  next(state);
}

const fail = (state: State, job: Running, error: Error): void => finish(state, job, (failed) => failed.reject(error));

/**
 * Ends the worker with the job: what it is doing cannot be stopped from outside, and a worker that refused a document
 * may be broken by it. The stack of MuPDF's WebAssembly has no guard: a document nested deep enough overwrites the data
 * next to it, and from then on MuPDF fails or hangs at other documents, sometimes without an error at the one that did
 * it. So a job that failed in a worker that served others gets one more try in a worker of its own: only what fails
 * there as well is the fault of the document.
 */
function abort(state: State, job: Running, code: PdfErrorCode): void {
  stop(state);
  if (code === "crashed" || job.alone || state.running !== job) {
    fail(state, job, new PdfError(code));
    return;
  }
  job.stopWatching();
  // No longer the worker of this job: its end must not fail the job
  job.sentTo = undefined;
  void send(state, job);
}

/** The app sends the type of an image as `Content-Type`: only the two the protocol has get there, whatever the worker names */
function known(job: Job, result: Result): boolean {
  if (job.op !== "image") return true;
  const { type } = result as ImageResult;
  return type === "image/png" || (!job.png && type === "image/jpeg");
}

function onMessage(state: State, response: WorkerResponse): void {
  const job = state.running;
  if (!job || response.id !== job.id) return;
  if (response.ok && known(job.job, response.result)) succeed(state, job, response.result);
  else if (response.ok) abort(state, job, "crashed");
  else if (response.code === "unreadable" || response.code === "password" || response.code === "page" || response.code === "too-large")
    abort(state, job, response.code);
  // "missing" twice, or an answer the protocol does not know
  else if (response.code !== "missing" || job.resent) abort(state, job, "crashed");
  else {
    state.held.delete(job.source.key);
    job.stopWatching();
    job.resent = true;
    void send(state, job);
  }
}

/**
 * A worker that grew beyond the memory limit within a short job is replaced before the result goes out: otherwise the
 * next job would be killed for it, and its document blamed.
 */
function succeed(state: State, job: Running, result: Result): void {
  const worker = job.sentTo;
  hold(state, job.source.key);
  job.stopWatching();
  job.sentTo = undefined;
  void residentBytes(worker?.pid).then((bytes) => {
    if (state.running !== job) return;
    if (bytes !== null && bytes > state.limits.maxMemoryBytes && state.worker === worker) stop(state);
    finish(state, job, (done) => done.resolve(result));
  });
}

function start(state: State): ChildProcess {
  const started = spawnWorker(state.limits.workerCommand);
  const gone = () => {
    if (state.worker === started) {
      state.worker = undefined;
      state.held = new Set();
    }
    if (state.running?.sentTo === started) fail(state, state.running, new PdfError("crashed"));
  };
  started.on("message", (message) => {
    if (state.worker === started) onMessage(state, message as WorkerResponse);
  });
  started.on("exit", gone);
  started.on("error", gone);
  return started;
}

async function send(state: State, job: Running): Promise<void> {
  let pdf: string | undefined;
  try {
    if (job.resent || !state.held.has(job.source.key)) {
      const bytes = await job.source.load();
      if (state.running !== job) return;
      if (bytes.byteLength > state.limits.maxBytes) throw new PdfError("too-large");
      pdf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
    }
  } catch (error) {
    fail(state, job, error instanceof Error ? error : new Error(String(error)));
    return;
  }
  job.alone = state.worker === undefined;
  state.worker ??= start(state);
  const worker = state.worker;
  job.sentTo = worker;
  job.stopWatching = watchWorker(worker, state.limits, (code) => abort(state, job, code));
  const request: WorkerRequest = { ...job.job, id: job.id, key: job.source.key, pdf };
  const lost = (): void => {
    if (state.running === job && job.sentTo === worker) abort(state, job, "crashed");
  };
  try {
    // An error here: the worker ended in this moment
    worker.send(request, (error) => {
      if (error) lost();
    });
  } catch {
    // Thrown instead: JSON cannot carry the request (a page number that is a BigInt), or the worker could not be started
    // and has no channel. Uncaught, the job would hold up all behind it until the time limit and end as `timeout`
    lost();
  }
}

function next(state: State): void {
  if (state.running) return;
  clearTimeout(state.idleTimer);
  // One signal can cancel several jobs. The next one may still be waiting for its abort listener to run.
  let pending = state.queue.shift();
  while (pending?.signal?.aborted) {
    pending.reject(new PdfError("aborted"));
    pending = state.queue.shift();
  }
  if (!pending) {
    // Frees the memory of the last documents. An idle reader does not keep the app from ending: neither this timer nor the worker (spawnWorker)
    state.idleTimer = setTimeout(() => stop(state), state.limits.idleMs);
    state.idleTimer.unref();
    return;
  }
  state.running = { ...pending, id: state.nextId++, resent: false, alone: false, sentTo: undefined, stopWatching: () => {} };
  void send(state, state.running);
}

function close(state: State): void {
  for (const waiting of state.queue.splice(0)) waiting.reject(new PdfError("closed"));
  const job = state.running;
  stop(state);
  if (job) fail(state, job, new PdfError("closed"));
  clearTimeout(state.idleTimer);
}

function enqueue(state: State, source: PdfSource, job: Job, signal?: AbortSignal): Promise<Result> {
  if (signal?.aborted) return Promise.reject(new PdfError("aborted"));
  if (state.running && state.queue.length >= state.maxWaiting) return Promise.reject(new PdfError("busy"));
  return new Promise<Result>((resolve, reject) => {
    const cancel = () => {
      const running = state.running;
      if (running?.job === job) {
        // Only a job already sent to MuPDF needs a hard stop. A late load is ignored in send().
        if (running.sentTo) stop(state);
        fail(state, running, new PdfError("aborted"));
        return;
      }
      const index = state.queue.indexOf(pending);
      if (index >= 0) {
        state.queue.splice(index, 1);
        pending.reject(new PdfError("aborted"));
      }
    };
    const pending: Pending = {
      source,
      job,
      signal,
      resolve(result) {
        signal?.removeEventListener("abort", cancel);
        resolve(result);
      },
      reject(error) {
        signal?.removeEventListener("abort", cancel);
        reject(error);
      },
    };
    signal?.addEventListener("abort", cancel);
    state.queue.push(pending);
    next(state);
  });
}

/** Longest text `search` takes: a sentence, not a document */
const MAX_QUERY = 256;

/** JSON has no Infinity: the worker would get null and take it for zero. The largest number that survives the way */
const finite = (limit: number): number => Math.min(limit, Number.MAX_SAFE_INTEGER);

export function createPdfReader(options: PdfReaderOptions = {}): PdfReader {
  const maxPixels = finite(options.maxPixels ?? 16_000_000);
  const maxPages = finite(options.maxPages ?? 200);
  const maxWords = finite(options.maxWords ?? 20_000);
  const maxHits = finite(options.maxHits ?? 1000);
  const state: State = {
    limits: {
      timeoutMs: options.timeoutMs ?? 20_000,
      idleMs: options.idleMs ?? 60_000,
      maxMemoryBytes: options.maxMemoryBytes ?? 512 * MIB,
      maxBytes: options.maxBytes ?? 64 * MIB,
      workerCommand: options.workerCommand ?? [process.execPath, WORKER_PATH],
    },
    queue: [],
    maxWaiting: options.maxWaiting ?? 100,
    worker: undefined,
    running: undefined,
    idleTimer: undefined,
    nextId: 1,
    held: new Set(),
  };
  const info = (source: PdfSource, sizes: number, options?: JobOptions) =>
    enqueue(state, source, { op: "info", maxPages: sizes }, options?.signal) as Promise<PdfInfo>;
  return {
    pageCount: async (source, options) => (await info(source, 0, options)).pages,
    info: (source, options) => info(source, maxPages, options),
    pageImage: async (source, page, size): Promise<PageImage> => {
      const target = imageTarget(size);
      const options = typeof size === "number" ? undefined : size;
      const image = (await enqueue(state, source, { op: "image", page, target, png: options?.format === "png", maxPixels }, options?.signal)) as ImageResult;
      return { ...image, bytes: new Uint8Array(Buffer.from(image.bytes, "base64")) };
    },
    pageText: (source, page, options) =>
      enqueue(state, source, { op: "text", page, maxWords, includeDiagonal: options?.includeDiagonal === true }, options?.signal) as Promise<PageText>,
    search: async (source, query, options): Promise<SearchResult> => {
      if (options?.signal?.aborted) throw new PdfError("aborted");
      if (typeof query !== "string" || query.length > MAX_QUERY) throw new RangeError(`query must be a string of at most ${MAX_QUERY} characters`);
      const trimmed = query.trim().replace(/\s+/g, " ");
      if (!/[\p{L}\p{N}]/u.test(trimmed)) return { hits: [], truncated: false };
      return (await enqueue(state, source, { op: "search", query: trimmed, maxHits, maxPages }, options?.signal)) as SearchResult;
    },
    close: () => close(state),
  };
}
