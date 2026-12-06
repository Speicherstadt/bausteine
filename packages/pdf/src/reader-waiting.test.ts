import { describe, expect, it } from "vitest";
import type { PdfReaderOptions } from "./reader.ts";
import { closingReaders, codeOf, counted, FAKE_WORKER, source } from "./testing/readers.ts";

const reader = closingReaders();
const fake = (options: PdfReaderOptions = {}) => reader({ workerCommand: FAKE_WORKER, ...options });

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
    // Refused, not remembered: there is room again
    expect((await read.info(late.source)).pages).toBeGreaterThan(0);
  });

  it("lets a hundred jobs wait when nothing else is said, and refuses one more", async () => {
    const read = fake();
    const running = read.info(source("heavy"));
    const waiting = Array.from({ length: 100 }, (_, i) => read.info(source(`waiting ${i}`)));
    expect(await codeOf(read.info(source("one more")))).toBe("busy");
    expect((await Promise.all([running, ...waiting])).every((info) => info.pages > 0)).toBe(true);
  });

  it("lets a job run with `maxWaiting: 0` and refuses the next while it runs", async () => {
    const read = fake({ maxWaiting: 0 });
    const running = read.info(source("heavy"));
    expect(await codeOf(read.info(source("a")))).toBe("busy");
    expect((await running).pages).toBeGreaterThan(0);
    expect((await read.info(source("a"))).pages).toBeGreaterThan(0);
  });
});
