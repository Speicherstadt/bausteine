import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadKeyFile } from "./key-file.ts";
import { KEY_BASE64, poolHolds, sharedPool } from "./test-helpers.ts";

const posix = process.platform !== "win32";
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("Key file", () => {
  it("creates the file once, with its folder, and returns the same key afterwards", async () => {
    const file = join(dir, "data", "secret.key");
    const [first, ...others] = await loadKeyFile(file);
    expect(others).toEqual([]);
    expect(first.bytes).toHaveLength(32);
    // One line, in standard base64
    expect(await readFile(file, "utf8")).toBe(`${Buffer.from(first.bytes).toString("base64")}\n`);
    expect((await loadKeyFile(file)).map((key) => key.id)).toEqual([first.id]);
    const [elsewhere] = await loadKeyFile(join(dir, "other.key"));
    expect(elsewhere.id).not.toBe(first.id);
  });

  it("reads a key somebody put there, with or without a trailing newline", async () => {
    await writeFile(join(dir, "a.key"), `${KEY_BASE64}\n`, { mode: 0o600 });
    await writeFile(join(dir, "b.key"), KEY_BASE64, { mode: 0o600 });
    expect((await loadKeyFile(join(dir, "a.key"))).map((key) => key.id)).toEqual(["630dcd29"]);
    expect((await loadKeyFile(join(dir, "b.key"))).map((key) => key.id)).toEqual(["630dcd29"]);
  });

  it("Angriff: an app that hands out the memory behind one of its small Buffers does not hand out the keys of the file", async () => {
    // Under Node that memory is the pool all small Buffers share (test-helpers.ts). Under Bun this shows nothing.
    const file = join(dir, "secret.key");
    const created = sharedPool();
    const [first] = await loadKeyFile(file);
    const text = (await readFile(file, "utf8")).trim();
    // Neither the bytes nor the line the new key was written as
    expect(poolHolds([created, sharedPool()], first.bytes)).toBe(false);
    expect(poolHolds([created, sharedPool()], new TextEncoder().encode(text))).toBe(false);
    // A file that is already there, with more than one key: looking for a key that stands twice copies none of them
    const old = randomBytes(32);
    await writeFile(file, `${text}\n${old.toString("base64url")}\n`);
    const read = sharedPool();
    expect(await loadKeyFile(file)).toHaveLength(2);
    expect(poolHolds([read, sharedPool()], first.bytes)).toBe(false);
    expect(poolHolds([read, sharedPool()], old)).toBe(false);
  });

  it("two starts at once end up with one key", async () => {
    const file = join(dir, "secret.key");
    const rings = await Promise.all(Array.from({ length: 8 }, () => loadKeyFile(file)));
    expect(rings.map((ring) => ring.length)).toEqual(Array.from({ length: 8 }, () => 1));
    expect(new Set(rings.map(([key]) => key.id)).size).toBe(1);
  });

  it("a start that meets the file before the other start has written the key into it waits for the key", async () => {
    const file = join(dir, "secret.key");
    // Creating the file and writing into it are two steps: this is the other start between them
    const other = await open(file, "wx", 0o600);
    const started = loadKeyFile(file).then(
      (keys) => keys.map((key) => key.id).join(),
      (error: Error) => error.message,
    );
    await sleep(50);
    await other.writeFile(`${KEY_BASE64}\n`);
    await other.close();
    expect(await started).toBe("630dcd29");
  });

  it.skipIf(!posix)("Angriff: other users of the machine reading the key", async () => {
    const file = join(dir, "secret.key");
    await loadKeyFile(file);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    await chmod(file, 0o644);
    await loadKeyFile(file);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it.skipIf(!posix)("Angriff: a key file only the group or only others can read is closed too", async () => {
    const file = join(dir, "secret.key");
    await loadKeyFile(file);
    for (const mode of [0o640, 0o604]) {
      await chmod(file, mode);
      await loadKeyFile(file);
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }
  });

  it("Angriff: a damaged or foreign file is refused and left as it is, not replaced by a new key", async () => {
    const file = join(dir, "secret.key");
    // Nothing but blank lines is an empty file
    for (const content of ["", "\n \r\n\t\n", "not a key", Buffer.alloc(16).toString("base64"), `${KEY_BASE64}${KEY_BASE64}`]) {
      await writeFile(file, content, { mode: 0o600 });
      await expect(loadKeyFile(file)).rejects.toThrow("not a key (expected 32 bytes as base64 or base64url); the file is left untouched");
      expect(await readFile(file, "utf8")).toBe(content);
    }
  });

  it.skipIf(!posix || process.getuid?.() === 0)("Angriff: an unreadable key file is not replaced by a new key", async () => {
    const file = join(dir, "secret.key");
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o000 });
    await expect(loadKeyFile(file)).rejects.toThrow();
    await chmod(file, 0o600);
    expect((await readFile(file, "utf8")).trim()).toBe(KEY_BASE64);
  });

  // Mode 000 keeps the system from writing the file as well; with 0200 only the code stands between it and a new key
  it.skipIf(!posix || process.getuid?.() === 0)("Angriff: a key file that can be written but not read is not replaced by a new key", async () => {
    const file = join(dir, "secret.key");
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    await chmod(file, 0o200);
    await expect(loadKeyFile(file)).rejects.toThrow();
    await chmod(file, 0o600);
    expect((await readFile(file, "utf8")).trim()).toBe(KEY_BASE64);
  });

  it("Angriff: a path that is a folder is an error, not a new key", async () => {
    await expect(loadKeyFile(dir)).rejects.toThrow();
  });
});
