import type * as fs from "node:fs/promises";
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_BASE64, loadKeyFile, startsEnded } from "./test-helpers.ts";

/** What loadKeyFile called fsync on, files and folders apart */
const synced = { files: [] as string[], folders: [] as string[] };
/** The fsync on `path` fails with `error` */
const failing: { path?: string; error?: Error } = {};
/** How many folders are open at the moment, and the most that were open at once */
const folders = { open: 0, most: 0 };
/** Runs once, right after the start has made the folders of the key file: another start creates the file in between */
const afterMkdir: { run?: () => Promise<void> } = {};
/** The write into the new key file fails with this error, as on a full disk */
const writing: { error?: Error } = {};

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const open: typeof real.open = async (path, flags, mode) => {
    const handle = await real.open(path, flags, mode);
    if (typeof flags === "number" && (flags & real.constants.O_DIRECTORY) !== 0) {
      folders.open += 1;
      folders.most = Math.max(folders.most, folders.open);
      const close = handle.close.bind(handle);
      handle.close = async () => {
        folders.open -= 1;
        return close();
      };
    }
    if (flags === "wx" && writing.error) {
      const { error } = writing;
      handle.writeFile = async () => {
        throw error;
      };
    }
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if (String(path) === failing.path && failing.error) throw failing.error;
      ((await handle.stat()).isDirectory() ? synced.folders : synced.files).push(String(path));
      return sync();
    };
    return handle;
  };
  const mkdir = (async (...args: Parameters<typeof real.mkdir>) => {
    const made = await real.mkdir(...args);
    const { run } = afterMkdir;
    afterMkdir.run = undefined;
    await run?.();
    return made;
  }) as typeof real.mkdir;
  return { ...real, open, mkdir };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  synced.files.length = 0;
  synced.folders.length = 0;
  folders.open = 0;
  folders.most = 0;
});
afterEach(async () => {
  await startsEnded();
  delete failing.path;
  delete failing.error;
  delete afterMkdir.run;
  delete writing.error;
  await chmod(join(dir, "base"), 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const failure = (code: string) => Object.assign(new Error(`${code}: fsync failed`), { code });

/** Every folder above `folder`, from the parts of its path */
const above = (folder: string): string[] => {
  const parts = folder.split(sep);
  return parts.slice(1).map((_, i) => parts.slice(0, parts.length - 1 - i).join(sep) || sep);
};

describe("Key file, made durable at every start: after waiting, after the race, folder by folder", () => {
  // README, "Key file": another start may still be creating the file. Found empty, it is looked at again until it
  // holds the key; the look that finds the key is the one the start goes on with.
  it.skipIf(process.platform === "win32")(
    "makes the key file durable when it found it empty at first and the other start has written the key since",
    async () => {
      const file = join(dir, "secret.key");
      await writeFile(file, "", { mode: 0o600 });
      const start = loadKeyFile(file);
      // The start has found the file empty and waits for the key (WRITE_WAIT_MS, one second)
      await sleep(100);
      await writeFile(file, `${KEY_BASE64}\n`);
      expect(await start).toHaveLength(1);
      expect(synced.files).toEqual([file]);
    },
  );

  // Another start creates the file after this one found none and before its own "wx": this one gets EEXIST
  it.skipIf(process.platform === "win32")("the start that loses the race for the new key file makes it durable before it goes on", async () => {
    const file = join(dir, "secret.key");
    afterMkdir.run = () => writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600, flag: "wx" });
    expect(await loadKeyFile(file)).toHaveLength(1);
    expect(synced.files).toEqual([file]);
  });

  // README, "Key file": left out are a folder the app may not read and whatever lies on a file system without fsync;
  // the folders above it are not
  it.skipIf(process.platform === "win32")("makes every folder above one without fsync (EINVAL) durable as well", async () => {
    const file = join(dir, "keys", "secret.key");
    failing.path = dir;
    failing.error = failure("EINVAL");
    expect(await loadKeyFile(file)).toHaveLength(1);
    expect([...synced.folders].sort()).toEqual([join(dir, "keys"), ...above(dir)].sort());
  });

  // key-file-durable.ts: one folder after the other, each with one file open
  it.skipIf(process.platform === "win32")("opens one folder at a time", async () => {
    await loadKeyFile(join(dir, "a", "b", "secret.key"));
    expect(folders.most).toBe(1);
  });

  it.skipIf(process.platform === "win32")("leaves no folder open and opens none after the fsync of one failed", async () => {
    const file = join(dir, "a", "b", "secret.key");
    failing.path = join(dir, "a");
    failing.error = failure("EIO");
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "EIO" });
    expect({ open: folders.open, most: folders.most, synced: synced.folders }).toEqual({ open: 0, most: 1, synced: [join(dir, "a", "b")] });
  });

  // The system's error for an open file says no path (named.ts)
  it("the error of a failed write into the new key file names the file", async () => {
    const file = join(dir, "secret.key");
    writing.error = Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC", errno: -28, syscall: "write" });
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "ENOSPC", message: expect.stringContaining(file) });
  });
});

// As root the permissions do not apply
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("Key file, made durable at every start, below a folder the app may not read", () => {
  it("makes every folder above the one it may not read durable as well", async () => {
    // Write and search (0300) are enough for mkdir; an fsync needs the folder opened for reading
    await mkdir(join(dir, "base"), { mode: 0o300 });
    await chmod(join(dir, "base"), 0o300);
    const file = join(dir, "base", "keys", "secret.key");
    expect(await loadKeyFile(file)).toHaveLength(1);
    expect([...synced.folders].sort()).toEqual([join(dir, "base", "keys"), dir, ...above(dir)].sort());
  });
});
