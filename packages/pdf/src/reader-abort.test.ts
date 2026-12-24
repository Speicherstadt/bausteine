import { describe, expect, it, vi } from "vitest";
import { closingReaders, codeOf, counted, FAKE_WORKER, source } from "./testing/readers.ts";

const reader = closingReaders();
const fake = (maxWaiting = 1) => reader({ workerCommand: FAKE_WORKER, maxWaiting, timeoutMs: 2000 });

function blocked() {
  let release!: () => void;
  const bytes = new Promise<Uint8Array>((resolve) => {
    release = () => resolve(new Uint8Array([1]));
  });
  return { source: { key: "blocked", load: () => bytes }, release };
}

describe("cancelling one job", () => {
  it("refuses an already aborted call before loading or starting a worker, without leaking the reason", async () => {
    const read = fake();
    const pdf = counted("a");
    const signal = AbortSignal.abort(new Error("confidential"));
    const jobs = [
      read.pageCount(pdf.source, { signal }),
      read.info(pdf.source, { signal }),
      read.pageImage(pdf.source, 1, { width: 10, signal }),
      read.pageText(pdf.source, 1, { includeDiagonal: true, signal }),
      read.search(pdf.source, "test", { signal }),
    ];
    const results = await Promise.allSettled(jobs);
    expect(pdf.loads()).toBe(0);
    for (const result of results) expect(result).toMatchObject({ status: "rejected", reason: { code: "aborted", message: "The PDF job was aborted" } });
  });

  it("Angriff: an abandoned wait frees its place immediately, even while the first load is still pending", async () => {
    const read = fake();
    const first = blocked();
    const running = codeOf(read.info(first.source));
    const cancel = new AbortController();
    const waiting = counted("second");
    const second = codeOf(read.pageText(waiting.source, 1, { signal: cancel.signal }));
    cancel.abort();
    const third = codeOf(read.info(source("third")));
    first.release();
    expect(await Promise.all([running, second, third])).toEqual(["resolved", "aborted", "resolved"]);
    expect(waiting.loads()).toBe(0);
  });

  it("skips all other waits on the same signal when cancelling a load, then ignores its late result", async () => {
    const read = fake(3);
    const first = blocked();
    const cancel = new AbortController();
    const waiting = counted("same");
    const options = { signal: cancel.signal };
    const a = codeOf(read.info(first.source, options));
    const b = codeOf(read.search(waiting.source, "total", options));
    const c = codeOf(read.info(source("third")));
    cancel.abort();
    expect(waiting.loads()).toBe(0);
    // The next job must finish even if the cancelled load never returns.
    expect(await Promise.all([a, b, c])).toEqual(["aborted", "aborted", "resolved"]);
    first.release();
    expect(await codeOf(read.info(source("after late load")))).toBe("resolved");
    expect(waiting.loads()).toBe(0);
  });

  it("cancels a waiting and a running page count and continues with the next document", async () => {
    const read = fake();
    const running = new AbortController();
    const waiting = new AbortController();
    const pdf = counted("waiting");
    const first = codeOf(read.pageCount(source("hang"), { signal: running.signal }));
    const second = codeOf(read.pageCount(pdf.source, { signal: waiting.signal }));
    await Promise.resolve();
    waiting.abort();
    const next = read.pageCount(source("next"));
    running.abort();
    expect(await Promise.all([first, second])).toEqual(["aborted", "aborted"]);
    expect(pdf.loads()).toBe(0);
    expect(await next).toBeGreaterThan(0);
  });

  it("stops a running worker and serves the next job in a fresh process", async () => {
    const read = fake();
    const before = await read.info(source("before"));
    const cancel = new AbortController();
    const stuck = codeOf(read.info(source("hang"), { signal: cancel.signal }));
    const next = read.info(source("next"));
    // send() resumes after awaiting the source bytes and hands the job to the worker.
    await Promise.resolve();
    cancel.abort();
    const [outcome, after] = await Promise.all([stuck, next]);
    expect(outcome).toBe("aborted");
    expect(after.pages).not.toBe(before.pages);
  });

  it("removes the listener on success, failure, cancellation and close", async () => {
    const read = fake();
    const cancel = new AbortController();
    const options = { signal: cancel.signal };
    const remove = vi.spyOn(cancel.signal, "removeEventListener");
    await read.info(source("a"), options);
    expect(remove).toHaveBeenCalledTimes(1);
    expect(
      await codeOf(
        read.info(
          {
            key: "bad",
            load: () => {
              throw new Error("load");
            },
          },
          options,
        ),
      ),
    ).toBeInstanceOf(Error);
    expect(remove).toHaveBeenCalledTimes(2);
    const first = blocked();
    const running = codeOf(read.info(first.source, options));
    const waiting = codeOf(read.info(source("b"), options));
    read.close();
    first.release();
    expect(await Promise.all([running, waiting])).toEqual(["closed", "closed"]);
    expect(remove).toHaveBeenCalledTimes(4);
    const last = codeOf(read.info(source("c"), options));
    cancel.abort();
    expect(await last).toBe("aborted");
    expect(remove).toHaveBeenCalledTimes(5);
  });
});
