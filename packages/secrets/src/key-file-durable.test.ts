import type * as fs from "node:fs/promises";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile, startsEnded } from "./test-helpers.ts";

/** What loadKeyFile called fsync on, files and folders apart */
const synced = { files: [] as string[], folders: [] as string[] };
/** The fsync on `path` fails with `error` */
const failing: { path?: string; error?: Error } = {};

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const open: typeof real.open = async (path, ...rest) => {
    const handle = await real.open(path, ...rest);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if (String(path) === failing.path && failing.error) throw failing.error;
      ((await handle.stat()).isDirectory() ? synced.folders : synced.files).push(String(path));
      return sync();
    };
    return handle;
  };
  return { ...real, open };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  synced.files.length = 0;
  synced.folders.length = 0;
});
afterEach(async () => {
  await startsEnded();
  delete failing.path;
  delete failing.error;
  await chmod(join(dir, "base"), 0o700).catch(() => {});
  await rm(dir, { recursive: true, force: true });
});

const failure = (code: string) => Object.assign(new Error(`${code}: fsync failed`), { code });

/** Every folder above `folder`, built from the parts of its path, not with dirname as key-file.ts does */
const above = (folder: string): string[] => {
  const parts = folder.split(sep);
  return parts.slice(1).map((_, i) => parts.slice(0, parts.length - 1 - i).join(sep) || sep);
};

// A new file, and a new entry in a folder, survive a crash only with an fsync on the file and on that folder (fsync(2),
// DESCRIPTION). A key file lost that way takes with it everything encrypted with its key.
describe("Key file, made durable at every start", () => {
  it("makes the new key file durable before it returns", async () => {
    const file = join(dir, "secret.key");
    await loadKeyFile(file);
    expect(synced.files).toEqual([file]);
  });

  it.skipIf(process.platform === "win32")("makes the folders it creates durable, and every folder above them", async () => {
    const file = join(dir, "data", "keys", "secret.key");
    await loadKeyFile(file);
    expect([...synced.folders].sort()).toEqual([join(dir, "data", "keys"), join(dir, "data"), dir, ...above(dir)].sort());
  });

  it.skipIf(process.platform === "win32")("goes up to the top for a path relative to the working directory as well", async () => {
    const before = process.cwd();
    try {
      process.chdir(dir);
      // As the system names the working directory, through links (macOS: /var is /private/var)
      const here = process.cwd();
      await loadKeyFile(join("keys", "secret.key"));
      expect([...synced.folders].sort()).toEqual([join(here, "keys"), here, ...above(here)].sort());
    } finally {
      process.chdir(before);
    }
  });

  it.skipIf(process.platform === "win32")(
    "makes folders another start created durable as well: mkdir names a new folder only to the start that created it",
    async () => {
      await mkdir(join(dir, "data", "keys"), { recursive: true, mode: 0o700 });
      const file = join(dir, "data", "keys", "secret.key");
      await loadKeyFile(file);
      expect([...synced.folders].sort()).toEqual([join(dir, "data", "keys"), join(dir, "data"), dir, ...above(dir)].sort());
    },
  );

  it.skipIf(process.platform === "win32")("makes an existing key file durable as well, and every folder up to the top", async () => {
    const file = join(dir, "keys", "secret.key");
    await loadKeyFile(file);
    synced.files.length = 0;
    synced.folders.length = 0;
    await loadKeyFile(file);
    expect(synced.files).toEqual([file]);
    expect([...synced.folders].sort()).toEqual([join(dir, "keys"), dir, ...above(dir)].sort());
  });

  // The start before may have failed at its fsync or stopped short of it, as before a restart by the orchestrator
  it.skipIf(process.platform === "win32").each(["the key file", "its folder"])(
    "makes the key file durable at the next start when the fsync of %s failed at the first",
    async (what) => {
      const file = join(dir, "secret.key");
      failing.path = what === "the key file" ? file : dir;
      failing.error = failure("EIO");
      await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "EIO" });
      delete failing.path;
      synced.files.length = 0;
      synced.folders.length = 0;
      expect(await loadKeyFile(file)).toHaveLength(1);
      expect(synced.files).toEqual([file]);
      expect(synced.folders).toContain(dir);
    },
  );

  // Whichever loses the race (EEXIST) or finds the file first still empty must not go on before the file is durable
  it.skipIf(process.platform === "win32")("makes the key file durable in each of two starts at once", async () => {
    const file = join(dir, "secret.key");
    const [first, second] = await Promise.all([loadKeyFile(file), loadKeyFile(file)]);
    expect(second).toEqual(first);
    expect(synced.files).toEqual([file, file]);
    expect(synced.folders.filter((folder) => folder === dir)).toEqual([dir, dir]);
  });

  it.skipIf(process.platform === "win32")("fails the start when the fsync of an existing key file fails", async () => {
    const file = join(dir, "secret.key");
    await loadKeyFile(file);
    failing.path = file;
    failing.error = failure("EIO");
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "EIO", message: expect.stringContaining(file) });
  });

  // A file system without fsync (EINVAL, some EBADF for what is opened for reading) leaves nothing to do
  it.each(["EINVAL", "EBADF"])("goes on when the fsync of the key file fails with %s, at the first start and the next", async (code) => {
    const file = join(dir, "secret.key");
    failing.path = file;
    failing.error = failure(code);
    const keys = await loadKeyFile(file);
    expect(keys).toHaveLength(1);
    expect(await loadKeyFile(file)).toEqual(keys);
  });

  it("fails the start when the fsync of the new key file fails", async () => {
    const file = join(dir, "secret.key");
    failing.path = file;
    failing.error = failure("EIO");
    // The system's error for an open file names no path (named in key-file.ts)
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "EIO", message: expect.stringContaining(file) });
  });

  it.skipIf(process.platform === "win32")("fails the start when the fsync of its folder fails", async () => {
    failing.path = dir;
    failing.error = failure("EIO");
    await expect(loadKeyFile(join(dir, "secret.key"))).rejects.toMatchObject({ code: "EIO", message: expect.stringContaining(dir) });
  });

  // Linux answers EINVAL where the file system has no fsync for folders (vfs_fsync_range in fs/sync.c), some systems
  // EBADF for a folder opened for reading; PostgreSQL leaves such a folder out (fsync_fname_ext in fd.c)
  it.skipIf(process.platform === "win32").each(["EINVAL", "EBADF"])("leaves out a folder whose fsync fails with %s and goes on", async (code) => {
    const file = join(dir, "keys", "secret.key");
    failing.path = dir;
    failing.error = failure(code);
    expect(await loadKeyFile(file)).toHaveLength(1);
    expect(synced.files).toEqual([file]);
    expect(synced.folders).toContain(join(dir, "keys"));
  });

  // Tells the package it runs on Windows, as key-file-owner.test.ts does
  // Windows flushes a file only through a handle opened for writing (FlushFileBuffers), and a file that is there is
  // opened for reading only
  it("on Windows makes the new key file durable, leaves every folder out and an existing file", async () => {
    const file = join(dir, "data", "secret.key");
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    if (!platform) throw new Error("process.platform cannot be replaced");
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      expect(await loadKeyFile(file)).toHaveLength(1);
      expect(await loadKeyFile(file)).toHaveLength(1);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    expect(synced).toEqual({ files: [file], folders: [] });
  });
});

// As root the permissions do not apply
describe.skipIf(process.platform === "win32" || process.getuid?.() === 0)("Key file, below a folder the app may not read", () => {
  it("leaves that folder out, as PostgreSQL does, and makes the others durable", async () => {
    // Write and search (0300) are enough for mkdir; an fsync needs the folder opened for reading
    await mkdir(join(dir, "base"), { mode: 0o300 });
    await chmod(join(dir, "base"), 0o300);
    const file = join(dir, "base", "keys", "secret.key");
    expect(await loadKeyFile(file)).toHaveLength(1);
    expect(synced.folders).toContain(join(dir, "base", "keys"));
    expect(synced.folders).not.toContain(join(dir, "base"));
  });
});
