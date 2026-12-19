// What a start does with a key file that is there besides reading it (fsync through the handle it was read with, each
// folder up to the top opened for its fsync), and what whoever may write to a folder above the key can make of that
import { spawn, type ChildProcess, spawnSync } from "node:child_process";
import type * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_BASE64, loadKeyFile, startsEnded } from "./test-helpers.ts";

/** Every open of the start, with its path and its flags */
const opens: { path: string; flags: unknown }[] = [];
/** Runs once, right before the fsync of the key file, after every check of it */
const beforeFileSync: { run?: () => Promise<void> } = {};
/** Runs once, right before `path` is opened, whatever the flags: a folder, opened for its fsync once the key file is read and closed */
const beforeOpen: { path?: string; run?: () => Promise<void> } = {};

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const open: typeof real.open = async (path, flags, mode) => {
    if (beforeOpen.run && String(path) === beforeOpen.path) {
      const { run } = beforeOpen;
      beforeOpen.run = undefined;
      await run();
    }
    opens.push({ path: String(path), flags });
    const handle = await real.open(path, flags, mode);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if (beforeFileSync.run && !(await handle.stat()).isDirectory()) {
        const { run } = beforeFileSync;
        beforeFileSync.run = undefined;
        await run();
      }
      return sync();
    };
    return handle;
  };
  return { ...real, open };
});

/** The file system as it is, for what the tests themselves do */
const { chmod, mkdir, mkdtemp, readdir, readFile, rename, rm, stat, symlink, writeFile } = await vi.importActual<typeof fs>("node:fs/promises");
const { constants } = await vi.importActual<typeof import("node:fs")>("node:fs");

/** The key another user puts in the place of the app's */
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");
const OWN_KEY_ID = "630dcd29";

let dir: string;
let fifo: string | undefined;
let writer: ChildProcess | undefined;

/** Opens `path` for reading and writing, which on Linux does not wait at a FIFO and lets a reader that waits there go on */
const release = (path: string) => spawnSync("sh", ["-c", 'exec 3<>"$0"', path]);

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-angriff-"));
  opens.length = 0;
});
afterEach(async () => {
  if (fifo) release(fifo);
  await startsEnded();
  writer?.kill();
  writer = undefined;
  fifo = undefined;
  beforeFileSync.run = undefined;
  beforeOpen.run = undefined;
  beforeOpen.path = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** The app's key file, there from an earlier start */
const ownKeyFile = async (file: string) => {
  await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
  await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
};

/** Every folder from `folder` up to the top, from the parts of the path */
const upFrom = (folder: string): string[] => {
  const parts = folder.split(sep);
  return parts.map((_, i) => parts.slice(0, parts.length - i).join(sep) || sep);
};

const outcome = (file: string) =>
  loadKeyFile(file).then(
    (keys) => keys.map((key) => key.id).join(),
    (error: NodeJS.ErrnoException) => `refused: ${error.code}`,
  );

describe.skipIf(process.platform === "win32")("Key file that is there, at every start: fsync and the folders above", () => {
  it("opens nothing for writing and creates nothing: only the key file once, the question through /proc/self/fd and each folder above once", async () => {
    const file = join(dir, "data", "secret.key");
    await ownKeyFile(file);
    expect(await outcome(file)).toBe(OWN_KEY_ID);
    const writing = constants.O_WRONLY | constants.O_RDWR | constants.O_CREAT | constants.O_TRUNC | constants.O_APPEND;
    expect(opens.filter(({ flags }) => typeof flags !== "number" || (flags & writing) !== 0)).toEqual([]);
    const above = upFrom(join(dir, "data"));
    const folders = opens.filter(({ path }) => above.includes(path));
    expect(folders.map(({ path }) => path)).toEqual(above);
    // Something else in the place of a folder is refused before it is opened (O_DIRECTORY)
    expect(folders.filter(({ flags }) => ((flags as number) & constants.O_DIRECTORY) === 0)).toEqual([]);
    // The question through /proc/self/fd comes before and after the content is read (judged), as before this pull request
    const others = opens.filter(({ path }) => !above.includes(path)).map(({ path }) => path.replace(/\d+$/, "<fd>"));
    expect(others).toEqual(process.platform === "linux" ? [file, "/proc/self/fd/<fd>", "/proc/self/fd/<fd>"] : [file]);
  });

  it("Angriff: the key file swapped for another between its checks and its fsync: the start keeps the key it checked and leaves the other file as it is", async () => {
    const file = join(dir, "data", "secret.key");
    await ownKeyFile(file);
    const planted = join(dir, "data", "planted.key");
    await writeFile(planted, `${OTHER_KEY_BASE64}\n`, { mode: 0o644 });
    const before = await stat(planted);
    beforeFileSync.run = () => rename(planted, file);
    expect(await outcome(file)).toBe(OWN_KEY_ID);
    // The path was opened once, for the look; the fsync went through that handle
    expect(opens.filter(({ path }) => path === file)).toHaveLength(1);
    const after = await stat(file);
    expect({ ino: after.ino, mode: after.mode, mtimeMs: after.mtimeMs, content: await readFile(file, "utf8") }).toEqual({
      ino: before.ino,
      mode: before.mode,
      mtimeMs: before.mtimeMs,
      content: `${OTHER_KEY_BASE64}\n`,
    });
  });

  // Whoever may write to the folder above the app's folder swaps the app's folder once the key is read, right before it
  // is opened for its fsync: below it, the key file's folder has been made durable already where it is not the same
  it.for([
    { where: "the key file's own folder", below: [] as string[] },
    { where: "the folder above the key file's folder", below: ["keys"] },
  ])("Angriff: a FIFO in the place of $where, once the key is read, does not keep the start waiting", { timeout: 15_000 }, async ({ below }) => {
    const shared = join(dir, "shared");
    const app = join(shared, "app");
    await mkdir(shared, { mode: 0o755 });
    const file = join(app, ...below, "secret.key");
    await ownKeyFile(file);
    beforeOpen.path = app;
    beforeOpen.run = async () => {
      await rename(app, join(shared, "app.moved"));
      expect(spawnSync("mkfifo", ["-m", "600", app]).status).toBe(0);
      fifo = app;
      writer = spawn("sh", ["-c", 'sleep 4; exec 3<>"$0"', app], { stdio: "ignore" });
    };
    const start = outcome(file);
    const result = await Promise.race([start, sleep(2000).then(() => "still waiting after two seconds")]);
    expect((await stat(app)).isFIFO()).toBe(true);
    expect(result).toBe("refused: ENOTDIR");
  });

  it.runIf(process.platform === "linux")(
    "Angriff: a link to a device in the place of the key file's folder, once the key is read, is refused before the device is opened",
    async () => {
      const shared = join(dir, "shared");
      const app = join(shared, "app");
      await mkdir(shared, { mode: 0o755 });
      const file = join(app, "secret.key");
      await ownKeyFile(file);
      // /dev/tty, opened by a process without a terminal, answers ENXIO: that code would show that the device was opened
      beforeOpen.path = app;
      beforeOpen.run = async () => {
        await rename(app, join(shared, "app.moved"));
        await symlink("/dev/tty", app);
      };
      expect(await outcome(file)).toBe("refused: ENOTDIR");
    },
  );

  it("Angriff: a link to another folder in the place of the key file's folder, once the key is read: the start keeps its key and leaves that folder as it is", async () => {
    const shared = join(dir, "shared");
    const app = join(shared, "app");
    const elsewhere = join(dir, "elsewhere");
    await mkdir(shared, { mode: 0o755 });
    await mkdir(elsewhere, { mode: 0o755 });
    await writeFile(join(elsewhere, "secret.key"), `${OTHER_KEY_BASE64}\n`, { mode: 0o600 });
    await chmod(join(elsewhere, "secret.key"), 0o644);
    const file = join(app, "secret.key");
    await ownKeyFile(file);
    beforeOpen.path = app;
    beforeOpen.run = async () => {
      await rename(app, join(shared, "app.moved"));
      await symlink(elsewhere, app);
    };
    expect(await outcome(file)).toBe(OWN_KEY_ID);
    expect(await readdir(elsewhere)).toEqual(["secret.key"]);
    const planted = await stat(join(elsewhere, "secret.key"));
    expect({ mode: (planted.mode & 0o777).toString(8), content: await readFile(join(elsewhere, "secret.key"), "utf8") }).toEqual({
      mode: "644",
      content: `${OTHER_KEY_BASE64}\n`,
    });
    // The app's own file, where it was moved, is the same as before
    expect(await readFile(join(shared, "app.moved", "secret.key"), "utf8")).toBe(`${KEY_BASE64}\n`);
  });
});
