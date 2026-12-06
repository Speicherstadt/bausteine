import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import * as mupdf from "mupdf";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createPdfReader, PdfError, type PdfReader, type PdfReaderOptions, type PdfSource } from "./reader.ts";
import { FIRST_BASELINE, FONT_SIZE, LEFT, textPdf } from "./testing/pdf.ts";

const FAKE_WORKER = [process.execPath, fileURLToPath(new URL("./testing/fake-worker.ts", import.meta.url))];
const IDLE_APP = fileURLToPath(new URL("./testing/idle-app.ts", import.meta.url));
const KILLED_APP = fileURLToPath(new URL("./testing/killed-app.ts", import.meta.url));
const MIB = 1024 * 1024;

/** Whether the process still runs; one that ended and waits for its parent to ask (a zombie) does not */
function runs(pid: number): boolean {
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

/** Widths of Helvetica in thousandths of the font size (Adobe font metrics); the test PDF sets its text in it */
const HELVETICA: Record<string, number> = { R: 722, N: 722, e: 556, c: 500, h: 556, n: 556, u: 556, g: 556, r: 333, ".": 278, " ": 278, "-": 333 };
const widthOf = (text: string): number => ([...text].reduce((sum, char) => sum + (HELVETICA[char] ?? 556), 0) * FONT_SIZE) / 1000;

const readers: PdfReader[] = [];
function reader(options: PdfReaderOptions = {}): PdfReader {
  const created = createPdfReader(options);
  readers.push(created);
  return created;
}
afterEach(() => {
  for (const open of readers.splice(0)) open.close();
});

function counted(key: string, bytes: Uint8Array = new Uint8Array([1])): { source: PdfSource; loads: () => number } {
  let loads = 0;
  const load = () => {
    loads++;
    return bytes;
  };
  return { source: { key, load }, loads: () => loads };
}
const source = (key: string, bytes?: Uint8Array): PdfSource => counted(key, bytes).source;

/** The code a call fails with, or "resolved" */
const codeOf = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => "resolved",
    (error: unknown) => (error instanceof PdfError ? error.code : error),
  );

function encrypted(bytes: Uint8Array): Uint8Array {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf") as mupdf.PDFDocument;
  try {
    return doc.saveToBuffer("encrypt=aes-256,user-password=geheim,owner-password=geheim").asUint8Array().slice();
  } finally {
    doc.destroy();
  }
}

const invoice = textPdf([{ lines: ["Rechnung Nr. 2026-0042", "Netto 100,00"] }, { lines: ["Seite 2"], box: [0, 0, 300, 400] }]);

describe("reading a PDF", () => {
  it("counts the pages and gives their sizes in points", async () => {
    expect(await reader().info(source("invoice", invoice))).toEqual({
      pages: 2,
      sizes: [
        { width: 595, height: 842 },
        { width: 300, height: 400 },
      ],
    });
  });

  it("gives sizes for the first pages only, and still the full count", async () => {
    expect(await reader({ maxPages: 1 }).info(source("invoice", invoice))).toEqual({ pages: 2, sizes: [{ width: 595, height: 842 }] });
  });

  it("renders a page as PNG in the wanted width", async () => {
    const image = await reader().pageImage(source("invoice", invoice), 1, 400);
    expect([...image.png.subarray(0, 8)]).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expect(image.width).toBe(400);
    expect(image.height).toBeGreaterThanOrEqual(566);
    expect(image.height).toBeLessThanOrEqual(567);
    // What the reader reports is what the file says (IHDR: width and height from byte 16)
    const header = new DataView(image.png.buffer, image.png.byteOffset);
    expect([header.getUint32(16), header.getUint32(20)]).toEqual([image.width, image.height]);
  });

  it("gives the words of a line with their place on the page", async () => {
    const page = await reader().pageText(source("invoice", invoice), 1);
    expect(page).toMatchObject({ width: 595, height: 842, truncated: false });
    expect(page.lines.map((line) => line.words.map((word) => word.text))).toEqual([
      ["Rechnung", "Nr.", "2026-0042"],
      ["Netto", "100,00"],
    ]);
    const [first, second, third] = page.lines[0]?.words ?? [];
    expect(page.lines[0]?.rotation).toBe(0);
    expect(first?.x).toBeCloseTo(LEFT, 1);
    expect(first?.width).toBeCloseTo(widthOf("Rechnung"), 1);
    expect(second?.x).toBeCloseTo(LEFT + widthOf("Rechnung "), 1);
    expect(second?.width).toBeCloseTo(widthOf("Nr."), 1);
    expect(third?.x).toBeCloseTo(LEFT + widthOf("Rechnung Nr. "), 1);
    // The box stands on the baseline and is about as high as the font
    expect(first?.y).toBeLessThan(FIRST_BASELINE);
    expect((first?.y ?? 0) + (first?.height ?? 0)).toBeGreaterThan(FIRST_BASELINE);
    expect(first?.height).toBeGreaterThan(FONT_SIZE * 0.9);
    expect(first?.height).toBeLessThan(FONT_SIZE * 1.6);
    expect(page.lines[1]?.words[0]?.y).toBeCloseTo((first?.y ?? 0) + 14, 1);
  });

  it("places the words of a turned page (/Rotate) as the page is displayed", async () => {
    const turned = source("turned", textPdf([{ lines: ["Rechnung"], rotate: 90 }]));
    const read = reader();
    expect((await read.info(turned)).sizes).toEqual([{ width: 842, height: 595 }]);
    const page = await read.pageText(turned, 1);
    expect(page).toMatchObject({ width: 842, height: 595 });
    const [line] = page.lines;
    // Turned clockwise, the line runs downwards, 50 pt from the top; its baseline lies 62 pt from the right edge
    expect(line?.rotation).toBe(90);
    const word = line?.words[0];
    expect(word?.y).toBeCloseTo(LEFT, 1);
    expect(word?.height).toBeCloseTo(widthOf("Rechnung"), 1);
    expect(word?.x).toBeLessThan(842 - FIRST_BASELINE);
    expect((word?.x ?? 0) + (word?.width ?? 0)).toBeGreaterThan(842 - FIRST_BASELINE);
  });

  it("measures from the corner of a page box that does not start at zero", async () => {
    const shifted = source("shifted", textPdf([{ lines: ["Rechnung"], box: [100, 200, 695, 1042] }]));
    const page = await reader().pageText(shifted, 1);
    expect(page).toMatchObject({ width: 595, height: 842 });
    const word = page.lines[0]?.words[0];
    expect(word?.x).toBeCloseTo(LEFT, 1);
    expect(word?.y).toBeLessThan(FIRST_BASELINE);
    expect((word?.y ?? 0) + (word?.height ?? 0)).toBeGreaterThan(FIRST_BASELINE);
  });

  it("gives no lines for a page without text, as a scan is", async () => {
    expect(await reader().pageText(source("scan", textPdf([{ lines: [] }])), 1)).toEqual({ width: 595, height: 842, lines: [], truncated: false });
  });

  it("cuts a page with more words than allowed and says so", async () => {
    const page = await reader({ maxWords: 2 }).pageText(source("invoice", invoice), 1);
    expect(page.lines.flatMap((line) => line.words.map((word) => word.text))).toEqual(["Rechnung", "Nr."]);
    expect(page.truncated).toBe(true);
  });

  it("Angriff: markup in the text of the PDF comes back as plain text", async () => {
    const page = await reader().pageText(source("markup", textPdf([{ lines: ['<img src=x onerror="alert(1)">'] }])), 1);
    expect(page.lines[0]?.words.map((word) => word.text)).toEqual(["<img", "src=x", 'onerror="alert(1)">']);
  });

  it("reads a PDF of several megabytes", async () => {
    const large = textPdf([{ lines: ["Anlage"], padding: 8 * MIB }]);
    expect(large.byteLength).toBeGreaterThan(8 * MIB);
    const page = await reader().pageText(source("large", large), 1);
    expect(page.lines[0]?.words[0]?.text).toBe("Anlage");
  });

  it("takes Infinity as no limit: all sizes, all words, and the largest image the pixels allow", async () => {
    const pdf = source("invoice", invoice);
    const unlimited = reader({ maxPages: Number.POSITIVE_INFINITY, maxWords: Number.POSITIVE_INFINITY, maxPixels: Number.POSITIVE_INFINITY });
    expect((await unlimited.info(pdf)).sizes).toHaveLength(2);
    const page = await unlimited.pageText(pdf, 1);
    expect(page.lines.flatMap((line) => line.words.map((word) => word.text))).toEqual(["Rechnung", "Nr.", "2026-0042", "Netto", "100,00"]);
    expect(page.truncated).toBe(false);
    expect((await unlimited.pageImage(pdf, 2, 150)).width).toBe(150);
    // A4 within 250,000 pixels is about 420 wide
    const image = await reader({ maxPixels: 250_000 }).pageImage(pdf, 1, Number.POSITIVE_INFINITY);
    expect(image.width * image.height).toBeLessThanOrEqual(250_000);
    expect(image.width).toBeGreaterThan(400);
  });

  it("serves calls made at the same time one after the other", async () => {
    const read = reader();
    const both = source("invoice", invoice);
    const [info, image, text] = await Promise.all([read.info(both), read.pageImage(both, 2, 150), read.pageText(both, 2)]);
    expect(info.pages).toBe(2);
    expect([image.width, image.height]).toEqual([150, 200]);
    expect(text.lines[0]?.words.map((word) => word.text)).toEqual(["Seite", "2"]);
  });
});

describe("documents the worker holds", () => {
  it("loads a document once for all its pages", async () => {
    const read = reader();
    const held = counted("invoice", invoice);
    await read.info(held.source);
    await read.pageText(held.source, 1);
    await read.pageImage(held.source, 2, 100);
    expect(held.loads()).toBe(1);
  });

  it("loads a document again that the worker dropped for newer ones", async () => {
    const read = reader();
    const first = counted("first", invoice);
    await read.info(first.source);
    await read.info(source("second", textPdf([{ lines: ["zwei"] }])));
    await read.info(source("third", textPdf([{ lines: ["drei"] }])));
    expect((await read.pageText(first.source, 2)).lines[0]?.words[0]?.text).toBe("Seite");
    expect(first.loads()).toBe(2);
  });

  it("passes on what `load` throws and goes on with the next call", async () => {
    const read = reader();
    const gone = new Error("not in the store");
    const failed = read.info({
      key: "gone",
      load: () => {
        throw gone;
      },
    });
    const next = read.info(source("invoice", invoice));
    await expect(failed).rejects.toBe(gone);
    expect((await next).pages).toBe(2);
  });
});

describe("files the reader refuses", () => {
  it("Angriff: a file that is no PDF is unreadable, and the message says nothing about it", async () => {
    const read = reader();
    const noise = Uint8Array.from({ length: 4096 }, (_, index) => (index * 7919) % 251);
    const html = new TextEncoder().encode("<!doctype html><title>Rechnung</title><p>Kein PDF, geheim-4711</p>");
    await expect(read.info(source("noise", noise))).rejects.toMatchObject({ name: "PdfError", code: "unreadable", message: "The PDF could not be read" });
    await expect(read.pageText(source("html", html), 1)).rejects.toMatchObject({ code: "unreadable", message: "The PDF could not be read" });
    expect(await codeOf(read.pageImage(source("empty", new Uint8Array(0)), 1, 100))).toBe("unreadable");
  });

  it("takes a damaged PDF and a PDF without pages as unreadable: there is nothing to show", async () => {
    const read = reader();
    const cut = textPdf([{ lines: ["Rechnung 4711"] }]).subarray(0, 40);
    expect(await codeOf(read.info(source("cut", cut)))).toBe("unreadable");
    expect(await codeOf(read.info(source("no pages", textPdf([]))))).toBe("unreadable");
  });

  it("Angriff: a web page that carries the mark of a PDF in its first bytes is not laid out as a web page", async () => {
    const polyglot = new TextEncoder().encode("<!-- %PDF-1.4 --><!doctype html><title>Rechnung</title><p>Kein PDF, geheim-4711</p>");
    const read = reader();
    expect(await codeOf(read.info(source("polyglot", polyglot)))).toBe("unreadable");
    expect(await codeOf(read.pageText(source("polyglot", polyglot), 1))).toBe("unreadable");
  });

  it("Angriff: an image handed in as PDF is not opened as another format", async () => {
    const read = reader();
    const { png } = await read.pageImage(source("invoice", invoice), 1, 100);
    expect(await codeOf(read.info(source("png", png)))).toBe("unreadable");
  });

  it("Angriff: a PDF with a password is refused as such", async () => {
    const read = reader();
    const locked = source("locked", encrypted(invoice));
    expect(await codeOf(read.info(locked))).toBe("password");
    expect(await codeOf(read.pageText(locked, 1))).toBe("password");
  });

  it("Angriff: a page the document does not have", async () => {
    const read = reader();
    const pdf = source("invoice", invoice);
    for (const page of [0, 3, -1, 1.5, Number.NaN, 1e12]) expect(await codeOf(read.pageText(pdf, page)), String(page)).toBe("page");
    expect(await codeOf(read.pageImage(pdf, 3, 100))).toBe("page");
  });

  it("Angriff: a page of 200 by 200 inches asked for at a huge width stays within the pixel limit", async () => {
    const huge = source("huge", textPdf([{ lines: ["x"], box: [0, 0, 14_400, 14_400] }]));
    const image = await reader({ maxPixels: 250_000 }).pageImage(huge, 1, 1_000_000);
    expect(image.width * image.height).toBeLessThanOrEqual(250_000);
    expect(image.width).toBeGreaterThan(450);
  });

  it("Angriff: a file larger than allowed never reaches the worker", async () => {
    const read = reader({ maxBytes: invoice.byteLength - 1, workerCommand: FAKE_WORKER });
    await expect(read.info(source("big", invoice))).rejects.toMatchObject({ code: "too-large" });
    // The fake worker would have answered with a page count
    expect((await reader({ maxBytes: invoice.byteLength, workerCommand: FAKE_WORKER }).info(source("fits", invoice))).pages).toBeGreaterThan(0);
  });

  it("refuses a width below one pixel before anything is read", async () => {
    const pdf = counted("invoice", invoice);
    await expect(reader().pageImage(pdf.source, 1, 0)).rejects.toBeInstanceOf(RangeError);
    await expect(reader().pageImage(pdf.source, 1, Number.NaN)).rejects.toBeInstanceOf(RangeError);
    expect(pdf.loads()).toBe(0);
  });
});

describe("limits of the worker process", () => {
  const fake = (options: PdfReaderOptions = {}) => reader({ workerCommand: FAKE_WORKER, ...options });

  it("Angriff: a job that never ends is killed after the time limit, the next one runs in a new process", async () => {
    const read = fake({ timeoutMs: 1500 });
    const before = (await read.info(source("a"))).pages;
    const started = Date.now();
    await expect(read.info(source("hang"))).rejects.toMatchObject({ code: "timeout", message: "Reading the PDF exceeded the time limit" });
    expect(Date.now() - started).toBeLessThan(5000);
    const after = (await read.info(source("a"))).pages;
    expect(after).not.toBe(before);
  });

  it("Angriff: a job that eats memory is killed at the memory limit, long before the time limit", async () => {
    const read = fake({ maxMemoryBytes: 256 * MIB, timeoutMs: 60_000 });
    const started = Date.now();
    expect(await codeOf(read.info(source("hog")))).toBe("memory");
    expect(Date.now() - started).toBeLessThan(20_000);
    expect((await read.info(source("a"))).pages).toBeGreaterThan(0);
  });

  it("Angriff: a job that grew the worker beyond the limit and still answered does not get the next document killed", async () => {
    // The looks at the memory during a job stand still: one of them could come before the answer and end the job itself
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    try {
      const read = fake({ maxMemoryBytes: 256 * MIB });
      const bloated = (await read.info(source("bloat"))).pages;
      const next = (await read.info(source("a"))).pages;
      expect(next).not.toBe(bloated);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not blame a document for the memory the worker holds from the documents before", async () => {
    const read = fake({ maxMemoryBytes: 256 * MIB });
    // Each of the two takes 150 MiB and keeps them, as the worker keeps a document open: alone below the limit, together above
    const first = (await read.info(source("heavy 1"))).pages;
    const second = (await read.info(source("heavy 2"))).pages;
    // Answered by a process of its own
    expect(second).not.toBe(first);
  });

  it("Angriff: a job that eats memory in a worker that served others before is refused after one try in a worker of its own", async () => {
    const read = fake({ maxMemoryBytes: 256 * MIB, timeoutMs: 60_000 });
    await read.info(source("a"));
    const hog = counted("hog");
    expect(await codeOf(read.info(hog.source))).toBe("memory");
    // Sent a second time to the new worker, and not again after that
    expect(hog.loads()).toBe(2);
    expect((await read.info(source("a"))).pages).toBeGreaterThan(0);
  });

  it("Angriff: the worker inherits nothing from the environment of the app", async () => {
    process.env.PDF_TEST_DATABASE_URL = "postgres://app:geheim@db/app";
    try {
      const page = await fake().pageText(source("env"), 1);
      const names = page.lines[0]?.words.map((word) => word.text) ?? [];
      expect(names).toContain("PATH");
      expect(names).not.toContain("PDF_TEST_DATABASE_URL");
      // What the shell and the runtime add themselves
      expect(names.filter((name) => !["PATH", "PWD", "OLDPWD", "SHLVL", "_", "NODE_CHANNEL_FD", "NODE_CHANNEL_SERIALIZATION_MODE"].includes(name))).toEqual([]);
    } finally {
      delete process.env.PDF_TEST_DATABASE_URL;
    }
  });

  it("Angriff: files someone put into the temp directory neither run in the worker nor set its environment", async () => {
    const before = process.env.TMPDIR;
    const planted = mkdtempSync(join(tmpdir(), "pdf-planted-"));
    const ran = join(planted, "ran");
    // Bun reads both from the directory it is started in: bunfig.toml names code to load first, .env sets variables
    writeFileSync(join(planted, "bunfig.toml"), 'preload = ["./first.ts"]\n');
    writeFileSync(join(planted, "first.ts"), `require("node:fs").writeFileSync(${JSON.stringify(ran)}, "");\n`);
    writeFileSync(join(planted, ".env"), "PDF_TEST_PLANTED=1\n");
    process.env.TMPDIR = planted;
    try {
      const page = await fake().pageText(source("env"), 1);
      expect(existsSync(ran)).toBe(false);
      expect(page.lines[0]?.words.map((word) => word.text)).not.toContain("PDF_TEST_PLANTED");
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
      rmSync(planted, { recursive: true, force: true });
    }
  });

  it("reports a worker that ends in the middle of a job and starts a new one for the next", async () => {
    const read = fake();
    expect(await codeOf(read.info(source("exit")))).toBe("crashed");
    expect((await read.info(source("a"))).pages).toBeGreaterThan(0);
  });

  it("reports a worker that cannot be started", async () => {
    expect(await codeOf(reader({ workerCommand: ["/nonexistent/pdf-worker"] }).info(source("a")))).toBe("crashed");
  });

  it("reports a MuPDF that does not load as a crashed worker, not as a document that cannot be read", async () => {
    // The worker as a deployment ships it, next to a mupdf whose WebAssembly fails to load
    const dir = await mkdtemp(join(tmpdir(), "pdf-worker-"));
    try {
      await cp(fileURLToPath(new URL(".", import.meta.url)), join(dir, "src"), { recursive: true });
      await mkdir(join(dir, "node_modules", "mupdf"), { recursive: true });
      await writeFile(join(dir, "node_modules", "mupdf", "package.json"), JSON.stringify({ name: "mupdf", type: "module", main: "index.js" }));
      const broken = 'await new Promise((resolve) => setTimeout(resolve, 200));\nthrow new Error("WebAssembly could not be loaded");\n';
      await writeFile(join(dir, "node_modules", "mupdf", "index.js"), broken);
      const read = reader({ workerCommand: [process.execPath, join(dir, "src", "worker.ts")] });
      expect(await codeOf(read.info(source("invoice", invoice)))).toBe("crashed");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("sends the document once more when the worker has lost it, and gives up after that", async () => {
    const lost = counted("lost");
    expect(await codeOf(fake().info(lost.source))).toBe("crashed");
    expect(lost.loads()).toBe(2);
  });

  it("Angriff: an error code the protocol does not know never becomes the message of the error", async () => {
    await expect(fake().info(source("strange"))).rejects.toMatchObject({ code: "crashed", message: "The PDF worker ended unexpectedly" });
  });

  it("ends the worker after the idle time and starts a new one with the next call", async () => {
    const read = fake({ idleMs: 100 });
    const before = (await read.info(source("a"))).pages;
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect((await read.info(source("a"))).pages).not.toBe(before);
  });

  it("keeps the app alive for a job but not while it is idle, and the worker ends with the app", async () => {
    const folder = mkdtempSync(join(tmpdir(), "pdf-idle-"));
    try {
      const pidFile = join(folder, "pid");
      const started = Date.now();
      const { stdout } = await promisify(execFile)(process.execPath, [IDLE_APP, pidFile], { timeout: 25_000 });
      // The second read came after an idle moment and was still waited for
      expect(stdout.trim().split("\n")).toEqual(["1", "1"]);
      // The app did not wait for the idle time of the reader (60 s) to pass
      expect(Date.now() - started).toBeLessThan(20_000);
      const worker = Number(readFileSync(pidFile, "utf8"));
      expect(worker).toBeGreaterThan(0);
      await expect.poll(() => runs(worker), { timeout: 10_000 }).toBe(false);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, 40_000);

  it("Angriff: a worker in a page that never finishes does not outlive an app that was killed", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pdf-killed-"));
    const pidFile = join(dir, "pid");
    const app = spawn(process.execPath, [KILLED_APP, pidFile], { stdio: ["ignore", "pipe", "ignore"] });
    let printed = "";
    app.stdout.on("data", (chunk: Buffer) => {
      printed += chunk.toString();
    });
    let worker = 0;
    try {
      await expect.poll(() => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")), { timeout: 10_000 }).toBeGreaterThan(0);
      worker = Number(readFileSync(pidFile, "utf8"));
      // Time to load MuPDF and to get deep into the page
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(printed).toBe("");
      expect(runs(worker)).toBe(true);
      app.kill("SIGKILL");
      // Nobody is left to enforce the limits of time and memory
      await expect.poll(() => runs(worker), { timeout: 5000 }).toBe(false);
    } finally {
      app.kill("SIGKILL");
      if (worker > 0 && runs(worker)) process.kill(worker, "SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("starts a new worker when the waiting one was ended from outside", async () => {
    const read = fake();
    const before = (await read.info(source("a"))).pages;
    // The fake worker gives its process id as page count
    process.kill(before, "SIGKILL");
    await new Promise((resolve) => setTimeout(resolve, 100));
    const after = (await read.info(source("a"))).pages;
    expect(after).not.toBe(before);
  });

  it("rejects what is running and waiting when it is closed, and works again afterwards", async () => {
    const read = fake();
    const running = codeOf(read.info(source("hang")));
    const waiting = codeOf(read.info(source("a")));
    await new Promise((resolve) => setTimeout(resolve, 50));
    read.close();
    expect(await Promise.all([running, waiting])).toEqual(["closed", "closed"]);
    expect((await read.info(source("a"))).pages).toBeGreaterThan(0);
  });
});
