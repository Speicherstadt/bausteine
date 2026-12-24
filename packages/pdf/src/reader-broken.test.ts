import { describe, expect, it } from "vitest";
import type { PdfReader, PdfSource } from "./reader.ts";
import { nestedPdf, textPdf } from "./testing/pdf.ts";
import { closingReaders, codeOf, counted, FAKE_WORKER, source } from "./testing/readers.ts";

const reader = closingReaders();
const invoice = (key: string): PdfSource => source(key, textPdf([{ lines: ["Rechnung"] }]));
const wordsOf = async (read: PdfReader, key: string): Promise<string[]> =>
  (await read.pageText(invoice(key), 1)).lines.flatMap((line) => line.words.map((word) => word.text));

describe("a document that breaks MuPDF", () => {
  const jobs: [string, (read: PdfReader, pdf: PdfSource) => Promise<unknown>][] = [
    ["an image", (read, pdf) => read.pageImage(pdf, 1, 100)],
    ["the words", (read, pdf) => read.pageText(pdf, 1)],
    ["a search", (read, pdf) => read.search(pdf, "Rechnung")],
  ];
  it.each(jobs)("Angriff: forms nested too deep for %s are unreadable, and the documents after them are not", async (_name, job) => {
    const read = reader();
    await read.info(invoice("before"));
    expect(await codeOf(job(read, source("nested", nestedPdf(200))))).toBe("unreadable");
    expect((await read.info(invoice("before"))).pages).toBe(1);
    expect(await wordsOf(read, "after")).toEqual(["Rechnung"]);
    expect((await read.pageImage(invoice("after"), 1, 100)).width).toBe(100);
  });

  // At the depth where the stack just runs over, MuPDF still answers. The next document fails, or it hangs: that
  // depends on what the worker did before
  it.each(jobs)("Angriff: a document that breaks MuPDF without an error of its own does not cost the next one %s", { timeout: 40_000 }, async (_name, job) => {
    const codes: unknown[] = [];
    const before = (read: PdfReader) => [() => read.pageText(invoice("before"), 1), () => read.search(invoice("before"), "Rechnung")];
    for (const [depth, first] of [31, 32, 33].flatMap((depth) => [0, 1].map((first) => [depth, first] as const))) {
      const read = reader({ timeoutMs: 3000 });
      await before(read)[first]?.();
      codes.push(await codeOf(read.pageText(source("nested", nestedPdf(depth)), 1)));
      expect(await codeOf(job(read, invoice("after")))).toBe("resolved");
    }
    // The depths reach from a page MuPDF reads to one it fails at
    expect(new Set(codes)).toEqual(new Set(["resolved", "unreadable"]));
  });

  it("tries a document that fails in a worker that served others once more in a worker of its own, and not again", async () => {
    const read = reader();
    await read.info(invoice("before"));
    const nested = counted("nested", nestedPdf(200));
    expect(await codeOf(read.pageText(nested.source, 1))).toBe("unreadable");
    expect(nested.loads()).toBe(2);
  });

  it.each(["unreadable", "password", "page", "too-large"])(
    "Angriff: a broken worker that refuses the next document with %s does not decide, a new one reads it",
    async (code) => {
      const read = reader({ workerCommand: FAKE_WORKER });
      // The fake worker answers with its process id as the number of pages
      const broken = (await read.info(source("before"))).pages;
      const refused = counted(`refused:${code}`);
      expect((await read.info(refused.source)).pages).not.toBe(broken);
      expect(refused.loads()).toBe(2);
    },
  );

  it("does the same with a document that hangs", async () => {
    const read = reader({ workerCommand: FAKE_WORKER, timeoutMs: 1500 });
    await read.info(source("before"));
    const hang = counted("hang");
    expect(await codeOf(read.info(hang.source))).toBe("timeout");
    expect(hang.loads()).toBe(2);
  });
});
