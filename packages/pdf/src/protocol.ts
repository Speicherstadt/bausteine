/*
 * Messages between reader.ts and the worker process, as JSON over the IPC channel. The PDF travels as Base64 and only
 * when the worker does not hold the document: it keeps the last ones open under the key of the caller.
 */
import type { Dimensions } from "./image-size.ts";
import type { ImageType, PageSize, PageText, SearchResult } from "./types.ts";

/**
 * Documents the worker keeps open: paging through one file and switching between two does not parse them again. The
 * reader counts along, so it knows without asking which ones the worker has dropped.
 */
export const MAX_OPEN = 2;

export type Job =
  | { op: "info"; maxPages: number }
  | { op: "image"; page: number; target: number | Dimensions; png: boolean; maxPixels: number }
  | { op: "text"; page: number; maxWords: number; includeDiagonal: boolean }
  | { op: "search"; query: string; maxHits: number; maxPages: number };

export type WorkerRequest = Job & {
  id: number;
  key: string;
  /** Base64; without it the worker answers "missing" unless it still holds the document */
  pdf?: string;
};

export interface InfoResult {
  pages: number;
  sizes: PageSize[];
}

export interface ImageResult {
  /** Base64 */
  bytes: string;
  type: ImageType;
  width: number;
  height: number;
}

/**
 * Never the message of MuPDF: it can quote names and text from the document, and the app may log what it gets.
 * "missing": the worker no longer holds the document, the reader sends it again.
 */
export type WorkerErrorCode = "missing" | "unreadable" | "password" | "page" | "too-large";

export type WorkerResponse =
  | { id: number; ok: true; result: InfoResult | ImageResult | PageText | SearchResult }
  | { id: number; ok: false; code: WorkerErrorCode };
