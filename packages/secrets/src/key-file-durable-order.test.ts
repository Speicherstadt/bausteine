import type * as fs from "node:fs/promises";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile, startsEnded } from "./test-helpers.ts";

/** What each fsync found: the size of the key file at its own fsync, and each folder that was synced while the key file was not there yet */
const seen = { fileSizes: [] as number[], foldersBeforeTheFile: [] as string[] };
/** The key file of the test, and a path whose open fails with `code` */
const state: { file?: string; failingOpen?: { path: string; code: string } } = {};

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const there = (path: string) => real.lstat(path).then(Boolean, () => false);
  const open: typeof real.open = async (path, ...rest) => {
    const failing = state.failingOpen;
    if (failing && String(path) === failing.path) throw Object.assign(new Error(`${failing.code}: open '${failing.path}'`), { code: failing.code });
    const handle = await real.open(path, ...rest);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      const info = await handle.stat();
      if (!info.isDirectory()) seen.fileSizes.push(info.size);
      else if (state.file && !(await there(state.file))) seen.foldersBeforeTheFile.push(String(path));
      return sync();
    };
    return handle;
  };
  return { ...real, open };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  seen.fileSizes.length = 0;
  seen.foldersBeforeTheFile.length = 0;
});
afterEach(async () => {
  await startsEnded();
  delete state.file;
  delete state.failingOpen;
  await rm(dir, { recursive: true, force: true });
});

// fsync(2), DESCRIPTION: it saves what the file and the folder hold at the moment of the call, not what comes after it
describe("Key file, made durable when it is created, in this order", () => {
  it("makes the key file durable once the key is in it: one line of 32 bytes as base64 and a line end, 45 bytes", async () => {
    state.file = join(dir, "secret.key");
    await loadKeyFile(state.file);
    expect(seen.fileSizes).toEqual([45]);
  });

  it.skipIf(process.platform === "win32")("makes each folder durable once the key file stands in it", async () => {
    state.file = join(dir, "data", "secret.key");
    await loadKeyFile(state.file);
    expect(seen.foldersBeforeTheFile).toEqual([]);
  });

  // README, "Key file": only a folder the app may not read is left out. No file left to open (EMFILE) is no such folder.
  it.skipIf(process.platform === "win32")("fails the start when its folder cannot be opened for the fsync for want of a file to open", async () => {
    state.file = join(dir, "secret.key");
    state.failingOpen = { path: dir, code: "EMFILE" };
    await expect(loadKeyFile(state.file)).rejects.toMatchObject({ code: "EMFILE" });
  });
});
