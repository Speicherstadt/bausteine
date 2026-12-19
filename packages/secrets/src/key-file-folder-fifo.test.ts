import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import type * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile, startsEnded } from "./test-helpers.ts";

/** What happens right after the start has created the key file, before it makes the folders durable */
const afterCreate: { run?: () => Promise<void> } = {};

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const open: typeof real.open = async (path, flags, mode) => {
    const handle = await real.open(path, flags, mode);
    if (flags === "wx" && afterCreate.run) {
      const { run } = afterCreate;
      afterCreate.run = undefined;
      await run();
    }
    return handle;
  };
  return { ...real, open };
});

/** The file system as it is, for what the tests themselves do */
const { mkdir, mkdtemp, rename, rm, stat } = await vi.importActual<typeof fs>("node:fs/promises");

let dir: string;
/** The FIFO a test put in the place of a folder, and the process that opens it for writing after a while */
let fifo: string | undefined;
let writer: ChildProcess | undefined;

/** Opens `path` for reading and writing, which on Linux does not wait at a FIFO and lets a reader that waits there go on */
const release = (path: string) => spawnSync("sh", ["-c", 'exec 3<>"$0"', path]);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
  // A start that still waits at the FIFO goes on before the folder is removed; nobody could open it for writing afterwards
  if (fifo) release(fifo);
  await startsEnded();
  writer?.kill();
  writer = undefined;
  fifo = undefined;
  afterCreate.run = undefined;
  await rm(dir, { recursive: true, force: true });
});

// Another user may write to the folder above the app's folder. At the first start, once the key file is created and
// before its folders are made durable, they put a FIFO in the place of the app's folder.
describe.skipIf(process.platform === "win32")("Key file, a folder on its way swapped for a FIFO at the first start", () => {
  it.for([
    { where: "the key file's own folder", below: [] as string[] },
    { where: "the folder above the key file's folder", below: ["keys"] },
  ])("Angriff: a FIFO in the place of $where does not keep the start waiting", { timeout: 15_000 }, async ({ below }) => {
    const shared = join(dir, "shared");
    const app = join(shared, "app");
    await mkdir(shared);
    const file = join(app, ...below, "secret.key");
    afterCreate.run = async () => {
      await rename(app, join(shared, "app.moved"));
      expect(spawnSync("mkfifo", ["-m", "600", app]).status).toBe(0);
      fifo = app;
      // Whoever put the FIFO there decides when a start waiting at it goes on: here after four seconds
      writer = spawn("sh", ["-c", 'sleep 4; exec 3<>"$0"', app], { stdio: "ignore" });
    };
    const start = loadKeyFile(file).then(
      () => "started",
      () => "refused",
    );
    const result = await Promise.race([start, sleep(2000).then(() => "still waiting after two seconds")]);
    expect((await stat(app)).isFIFO()).toBe(true);
    expect(result).toBe("refused");
  });
});
