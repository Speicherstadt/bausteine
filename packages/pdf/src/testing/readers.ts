/* What the tests of reader.ts share: readers that are closed after each test, sources, and a look at processes */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach } from "vitest";
import { createPdfReader, PdfError, type PdfReader, type PdfReaderOptions, type PdfSource } from "../reader.ts";

export const FAKE_WORKER = [process.execPath, fileURLToPath(new URL("./fake-worker.ts", import.meta.url))];
export const MIB = 1024 * 1024;

/** Whether the process still runs; one that ended and waits for its parent to ask (a zombie) does not */
export function runs(pid: number): boolean {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  try {
    return !/^\d+ \(.*\) Z /s.test(readFileSync(`/proc/${pid}/stat`, "utf8"));
  } catch {
    return true;
  }
}

/** For one test file: creates readers and closes them after each test */
export function closingReaders(): (options?: PdfReaderOptions) => PdfReader {
  const open: PdfReader[] = [];
  afterEach(() => {
    for (const reader of open.splice(0)) reader.close();
  });
  return (options = {}) => {
    const created = createPdfReader(options);
    open.push(created);
    return created;
  };
}

export function counted(key: string, bytes: Uint8Array = new Uint8Array([1])): { source: PdfSource; loads: () => number } {
  let loads = 0;
  const load = () => {
    loads++;
    return bytes;
  };
  return { source: { key, load }, loads: () => loads };
}
export const source = (key: string, bytes?: Uint8Array): PdfSource => counted(key, bytes).source;

/** The code a call fails with, or "resolved" */
export const codeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => "resolved",
    (error: unknown) => (error instanceof PdfError ? error.code : error),
  );
