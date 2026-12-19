import type * as fs from "node:fs/promises";
import { chmod, mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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

/** The folder and every folder above it */
const upToTheTop = (folder: string): string[] => (dirname(folder) === folder ? [folder] : [folder, ...upToTheTop(dirname(folder))]);

// A new file, and a new entry in a folder, survive a crash only with an fsync on the file and on that folder (fsync(2),
// DESCRIPTION). A key file lost that way takes with it everything encrypted with its key.
describe("Key file, made durable when it is created", () => {
  it("makes the new key file durable before it returns", async () => {
    const file = join(dir, "secret.key");
    await loadKeyFile(file);
    expect(synced.files).toEqual([file]);
  });

  it.skipIf(process.platform === "win32")("makes the folders it creates durable, and every folder above them", async () => {
    const file = join(dir, "data", "keys", "secret.key");
    await loadKeyFile(file);
    expect([...synced.folders].sort()).toEqual(upToTheTop(dirname(file)).sort());
  });

  it.skipIf(process.platform === "win32")(
    "makes folders another start created durable as well: mkdir names a new folder only to the start that created it",
    async () => {
      await mkdir(join(dir, "data", "keys"), { recursive: true, mode: 0o700 });
      const file = join(dir, "data", "keys", "secret.key");
      await loadKeyFile(file);
      expect([...synced.folders].sort()).toEqual(upToTheTop(dirname(file)).sort());
    },
  );

  it("gives an existing key file no fsync", async () => {
    const file = join(dir, "secret.key");
    await loadKeyFile(file);
    synced.files.length = 0;
    synced.folders.length = 0;
    await loadKeyFile(file);
    expect(synced).toEqual({ files: [], folders: [] });
  });

  it("fails the start when the fsync of the new key file fails", async () => {
    const file = join(dir, "secret.key");
    failing.path = file;
    failing.error = failure("EIO");
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "EIO" });
  });

  it.skipIf(process.platform === "win32")("fails the start when the fsync of its folder fails", async () => {
    failing.path = dir;
    failing.error = failure("EIO");
    await expect(loadKeyFile(join(dir, "secret.key"))).rejects.toMatchObject({ code: "EIO" });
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
