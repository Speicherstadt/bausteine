import { describe, expect, it } from "vitest";
import type { PdfReaderOptions } from "./reader.ts";
import { textPdf } from "./testing/pdf.ts";
import { closingReaders, codeOf, counted, FAKE_WORKER, source } from "./testing/readers.ts";

const reader = closingReaders();
const fake = (options: PdfReaderOptions = {}) => reader({ workerCommand: FAKE_WORKER, ...options });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("failures the reader remembers", () => {
  it("Angriff: a job that ran into the time limit is asked for again and again: it holds up the worker once", async () => {
    const read = fake({ timeoutMs: 1000 });
    const hang = counted("hang");
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    const started = Date.now();
    await expect(read.info(hang.source)).rejects.toMatchObject({ code: "timeout", message: "Reading the PDF exceeded the time limit" });
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    expect(Date.now() - started).toBeLessThan(500);
    // Refused before the document is loaded
    expect(hang.loads()).toBe(1);
  });

  it("Angriff: the same endless page asked for many times at once holds up the worker once, not once per call", async () => {
    const read = fake({ timeoutMs: 1000 });
    const hang = counted("hang");
    const behind = read.info(source("a"));
    const started = Date.now();
    const codes = await Promise.all([1, 2, 3, 4, 5].map(() => codeOf(read.info(hang.source))));
    expect(codes).toEqual(["timeout", "timeout", "timeout", "timeout", "timeout"]);
    expect(Date.now() - started).toBeLessThan(2500);
    expect(hang.loads()).toBe(1);
    expect((await behind).pages).toBeGreaterThan(0);
  });

  it("tries a job that ran into the time limit again after a while", async () => {
    const read = fake({ timeoutMs: 500, retryTimeoutMs: 200 });
    const hang = counted("hang");
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    await pause(250);
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    expect(hang.loads()).toBe(2);
  });

  it("Angriff: a page that exceeded the time limit is refused from then on, the other pages of the document are read", async () => {
    const read = fake({ timeoutMs: 1000 });
    const doc = counted("hang on 2");
    expect(await codeOf(read.pageText(doc.source, 2))).toBe("timeout");
    expect(await codeOf(read.pageText(doc.source, 2))).toBe("timeout");
    expect(doc.loads()).toBe(1);
    expect((await read.pageText(doc.source, 1)).lines).toHaveLength(1);
  });

  it("Angriff: a job that exceeded the memory limit is not given a worker again", async () => {
    const read = fake({ maxMemoryBytes: 256 * 1024 * 1024, timeoutMs: 60_000 });
    const hog = counted("hog");
    expect(await codeOf(read.info(hog.source))).toBe("memory");
    expect(await codeOf(read.info(hog.source))).toBe("memory");
    expect(hog.loads()).toBe(1);
  });

  it("Angriff: a file larger than allowed is loaded once, whatever is asked of it afterwards", async () => {
    const big = counted("big", textPdf([{ lines: ["a"] }]));
    const read = fake({ maxBytes: 10 });
    expect(await codeOf(read.info(big.source))).toBe("too-large");
    expect(await codeOf(read.pageText(big.source, 1))).toBe("too-large");
    expect(big.loads()).toBe(1);
  });

  it("asks the worker again after it ended in the middle of a job: that says nothing about the document", async () => {
    const read = fake();
    const exit = counted("exit");
    expect(await codeOf(read.info(exit.source))).toBe("crashed");
    expect(await codeOf(read.info(exit.source))).toBe("crashed");
    expect(exit.loads()).toBe(2);
  });

  it("keeps what it remembers when it is closed: the documents are the same afterwards", async () => {
    const read = fake({ timeoutMs: 500 });
    const hang = counted("hang");
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    read.close();
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    expect(hang.loads()).toBe(1);
  });

  it("remembers nothing with `maxFailures: 0`", async () => {
    const read = fake({ timeoutMs: 500, maxFailures: 0 });
    const hang = counted("hang");
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    expect(hang.loads()).toBe(2);
  });
});

describe("jobs that wait", () => {
  it("Angriff: more jobs than may wait are refused at once, those that wait are served", async () => {
    const read = fake({ maxWaiting: 2 });
    // Answers after a moment: the two behind it wait
    const running = read.info(source("heavy"));
    const waiting = [read.info(source("a")), read.info(source("b"))];
    const late = counted("c");
    await expect(read.info(late.source)).rejects.toMatchObject({ code: "busy", message: "The PDF reader has too many jobs waiting" });
    expect(late.loads()).toBe(0);
    expect((await running).pages).toBeGreaterThan(0);
    expect((await Promise.all(waiting)).map((info) => info.pages > 0)).toEqual([true, true]);
    // Not remembered: there is room again
    expect((await read.info(late.source)).pages).toBeGreaterThan(0);
  });

  it("lets a job run with `maxWaiting: 0` and refuses the next while it runs", async () => {
    const read = fake({ maxWaiting: 0 });
    const running = read.info(source("heavy"));
    expect(await codeOf(read.info(source("a")))).toBe("busy");
    expect((await running).pages).toBeGreaterThan(0);
    expect((await read.info(source("a"))).pages).toBeGreaterThan(0);
  });
});
