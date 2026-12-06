/*
 * What the reader remembers about jobs that failed. A document that failed at a limit fails there again, and asking
 * again would hold up the worker for the same time: for everyone, as the jobs run one after the other. The list lives
 * in the process of the app and is bounded; the oldest entry is dropped first.
 */
import type { Job } from "./protocol.ts";
import type { PdfErrorCode } from "./reader.ts";

/** Say nothing about the document: the worker ended, the reader was closed or had too many jobs waiting */
const PASSING: readonly PdfErrorCode[] = ["crashed", "closed", "busy"];
/** True for the whole document, whatever is asked of it. The other codes can be those of one page */
const WHOLE_DOCUMENT: readonly PdfErrorCode[] = ["password", "too-large"];

export interface Failures {
  /** The code the job failed with before, as long as that is remembered */
  find: (key: string, job: Job) => PdfErrorCode | undefined;
  note: (key: string, job: Job, code: PdfErrorCode) => void;
}

// As JSON: a key of the caller cannot be built to read as another document and job
const documentId = (key: string): string => JSON.stringify([key]);
const jobId = (key: string, job: Job): string => JSON.stringify([key, job.op, job.op === "info" ? 0 : job.page, job.op === "image" ? job.width : 0]);

/** `max` failures at most; one at the time limit is forgotten after `retryTimeoutMs`, the machine may only have been busy */
export function createFailures(max: number, retryTimeoutMs: number, now: () => number = Date.now): Failures {
  const known = new Map<string, { code: PdfErrorCode; until: number }>();
  const valid = (id: string): PdfErrorCode | undefined => {
    const entry = known.get(id);
    if (entry && entry.until <= now()) known.delete(id);
    return known.get(id)?.code;
  };
  return {
    find: (key, job) => valid(documentId(key)) ?? valid(jobId(key, job)),
    note(key, job, code) {
      if (PASSING.includes(code)) return;
      const id = WHOLE_DOCUMENT.includes(code) ? documentId(key) : jobId(key, job);
      // Noted again, it is the newest
      known.delete(id);
      known.set(id, { code, until: code === "timeout" ? now() + retryTimeoutMs : Number.POSITIVE_INFINITY });
      for (const oldest of known.keys()) {
        if (known.size <= max) break;
        known.delete(oldest);
      }
    },
  };
}
