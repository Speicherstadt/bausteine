/*
 * The process around the worker: started with nothing of the app, watched for time and memory. WebAssembly keeps a
 * hostile file out of the memory of the app, but nothing in it stops a loop or a document that needs gigabytes; only
 * the operating system does, by ending the process.
 */
import { type ChildProcess, execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";

const MEMORY_CHECK_MS = 100;

export function spawnWorker(command: readonly string[]): ChildProcess {
  // No core dump: the one of a crashed Bun process has several GB
  const worker = spawn("/bin/sh", ["-c", 'ulimit -c 0 && exec "$@"', "sh", ...command], {
    // Nothing the worker prints reaches the log of the app: MuPDF's warnings can quote the document
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    serialization: "json",
    // Nothing of the app is inherited: no database address, no keys
    env: { PATH: process.env.PATH ?? "" },
    // Bun reads bunfig.toml (its `preload` is code) and .env from the directory it starts in. Not the app's: its .env
    // has the keys. Not the temp directory: anyone on the machine can put files there
    cwd: "/",
  });
  // The worker alone never keeps the app from ending; a job does, by the timers that watch it (watchWorker). Without
  // the app the channel is gone and the worker ends by itself (in a job, which blocks it: worker.ts). Node counts the
  // channel apart from the process, Bun counts both as one and has no unref on the channel
  worker.unref();
  (worker.channel as { unref?: () => void } | null | undefined)?.unref?.();
  return worker;
}

/** Resident memory of a process: /proc on Linux, elsewhere `ps`; null when neither answers */
export async function residentBytes(pid: number | undefined): Promise<number | null> {
  if (pid === undefined) return null;
  try {
    const kib = /^VmRSS:\s+(\d+) kB$/m.exec(await readFile(`/proc/${pid}/status`, "utf8"))?.[1];
    return kib ? Number(kib) * 1024 : null;
  } catch {
    return new Promise((resolve) => {
      execFile("ps", ["-o", "rss=", "-p", String(pid)], (error, stdout) => resolve(error || !/^\s*\d+\s*$/.test(stdout) ? null : Number(stdout) * 1024));
    });
  }
}

/** Watches one job: the time from now and the memory of the worker. Returns how to stop watching */
export function watchWorker(
  worker: ChildProcess,
  limits: { timeoutMs: number; maxMemoryBytes: number },
  exceeded: (code: "timeout" | "memory") => void,
): () => void {
  let active = true;
  const timer = setTimeout(() => exceeded("timeout"), limits.timeoutMs);
  const memory = setInterval(() => {
    void residentBytes(worker.pid).then((bytes) => {
      if (active && bytes !== null && bytes > limits.maxMemoryBytes) exceeded("memory");
    });
  }, MEMORY_CHECK_MS);
  return () => {
    active = false;
    clearTimeout(timer);
    clearInterval(memory);
  };
}
