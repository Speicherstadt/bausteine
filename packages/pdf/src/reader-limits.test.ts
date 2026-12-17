import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it, vi } from "vitest";
import type { PdfReaderOptions } from "./reader.ts";
import { textPdf } from "./testing/pdf.ts";
import { closingReaders, codeOf, counted, FAKE_WORKER, MIB, runs, source } from "./testing/readers.ts";

const ENV_APP = fileURLToPath(new URL("./testing/env-app.ts", import.meta.url));
const IDLE_APP = fileURLToPath(new URL("./testing/idle-app.ts", import.meta.url));
const KILLED_APP = fileURLToPath(new URL("./testing/killed-app.ts", import.meta.url));
const LOUD_APP = fileURLToPath(new URL("./testing/loud-app.ts", import.meta.url));
const WORKER = fileURLToPath(new URL("./worker.ts", import.meta.url));

const reader = closingReaders();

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

  it("Angriff: the keys in the .env of the directory the app runs in do not reach the worker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pdf-app-"));
    try {
      writeFileSync(join(dir, ".env"), "PDF_TEST_API_KEY=geheim\n");
      const { stdout } = await promisify(execFile)(process.execPath, [ENV_APP], { cwd: dir, timeout: 25_000 });
      const names = JSON.parse(stdout) as { app: string[]; worker: string[] };
      // Bun reads .env from the directory it is started in: that is how the app got the key, and a worker started there would too
      expect(names.app).toContain("PDF_TEST_API_KEY");
      expect(names.worker).toContain("PATH");
      expect(names.worker).not.toContain("PDF_TEST_API_KEY");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("Angriff: what the worker prints, as MuPDF does with names and text from a broken file, reaches neither output of the app", async () => {
    const { stdout, stderr } = await promisify(execFile)(process.execPath, [LOUD_APP], { timeout: 25_000 });
    // The worker printed "geheim-4711" on both of its outputs before it answered
    expect(stdout).toBe("read\n");
    expect(stderr).not.toContain("geheim");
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
      expect(await codeOf(read.info(source("a", textPdf([{ lines: ["a"] }]))))).toBe("crashed");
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

  it("Angriff: an image type the protocol does not know never reaches the app, which would send it as Content-Type", async () => {
    await expect(fake().pageImage(source("html"), 1, 100)).rejects.toMatchObject({ code: "crashed", message: "The PDF worker ended unexpectedly" });
  });

  it("Angriff: a worker cannot return JPEG for a PNG request even though JPEG is valid in automatic mode", async () => {
    const read = fake();
    const pdf = source("jpeg");
    expect((await read.pageImage(pdf, 1, 1)).type).toBe("image/jpeg");
    await expect(read.pageImage(pdf, 1, { width: 1, format: "png" })).rejects.toMatchObject({ code: "crashed" });
    expect((await read.info(source("next"))).pages).toBeGreaterThan(0);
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

  it("Angriff: a worker that was still starting when the app was killed does not begin the page that never finishes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pdf-killed-"));
    const pidFile = join(dir, "pid");
    let worker = 0;
    try {
      // The app kills itself in the moment it has started the worker and sent the page
      const app = spawn(process.execPath, [KILLED_APP, pidFile, "at once"], { stdio: "ignore" });
      const signal = await new Promise((resolve) => app.on("exit", (_code, by) => resolve(by)));
      expect(signal).toBe("SIGKILL");
      await expect.poll(() => existsSync(pidFile) && Number(readFileSync(pidFile, "utf8")), { timeout: 10_000 }).toBeGreaterThan(0);
      worker = Number(readFileSync(pidFile, "utf8"));
      // The page arrives all the same, and the parent the worker finds is no longer the app
      await expect.poll(() => runs(worker), { timeout: 5000 }).toBe(false);
    } finally {
      if (worker > 0 && runs(worker)) process.kill(worker, "SIGKILL");
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);

  it("refuses to run without the channel of a reader: loaded into an app it would end the app when the parent of the app goes", async () => {
    await expect(promisify(execFile)(process.execPath, [WORKER], { timeout: 25_000 })).rejects.toMatchObject({ code: 1, stdout: "" });
  });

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
