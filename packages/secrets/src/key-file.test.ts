import { randomBytes } from "node:crypto";
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, symlink, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEY_BASE64, loadKeyFile, poolHolds, sharedPool, startsEnded } from "./test-helpers.ts";

const posix = process.platform !== "win32";
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
  await startsEnded();
  await rm(dir, { recursive: true, force: true });
});

const modeOf = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);

/** Why the start with this key file was refused */
const refusalOf = (file: string): Promise<string> =>
  loadKeyFile(file).then(
    () => "not refused",
    (error: Error) => error.message,
  );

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

  // 0444 is how a secret is copied out of a mount; with 0611 only the right to execute is left to take away
  it.skipIf(!posix).each(["444", "611"])("a key file with mode %s, which nobody but the owner may write, is closed without a word", async (mode) => {
    const file = join(dir, "secret.key");
    await writeFile(file, `${KEY_BASE64}\n`);
    await chmod(file, Number.parseInt(mode, 8));
    expect((await loadKeyFile(file)).map((key) => key.id)).toEqual(["630dcd29"]);
    expect(await modeOf(file)).toBe("600");
  });

  it.skipIf(!posix).each(["666", "662", "664", "660", "620", "602", "622"])(
    "Angriff: a key file its group or others may write (mode %s) may hold their key, so it is refused instead of closed",
    async (mode) => {
      // Closing it would hide that others could write to it, and keeps nobody out who has opened it before (key-file-read-only.test.ts)
      const file = join(dir, "secret.key");
      await writeFile(file, `${KEY_BASE64}\n`);
      await chmod(file, Number.parseInt(mode, 8));
      const refused = await refusalOf(file);
      // Where the file is, why it is refused, what to look at and how to set the permissions right
      expect(refused).toContain(`${file}: the key file can be written by its group or by others`);
      expect(refused).toContain("Make sure it still holds your key");
      expect(refused).toContain("chmod 600");
      expect(refused).not.toContain(KEY_BASE64);
      // Left as it is: the permissions too, which the operator sets right after a look at the key
      expect(await modeOf(file)).toBe(mode);
      expect(await readFile(file, "utf8")).toBe(`${KEY_BASE64}\n`);
    },
  );

  it.skipIf(!posix)("Angriff: what others wrote into the key file does not choose the message, and is not in it", async () => {
    const file = join(dir, "secret.key");
    // What others may write is theirs to choose: the refusal names the permissions, whether or not the content is a key
    for (const content of ["broken-content", `${KEY_BASE64}\n`]) {
      await writeFile(file, content);
      await chmod(file, 0o666);
      const refused = await refusalOf(file);
      expect(refused).toContain("the key file can be written by its group or by others");
      expect(refused).not.toContain("not a key");
      expect(refused).not.toContain(content.trim());
      expect(await modeOf(file)).toBe("666");
    }
    // The other way round: a file others may only read is refused for what it holds, and stays as open as it was
    await writeFile(file, "broken-content");
    await chmod(file, 0o644);
    expect(await refusalOf(file)).toBe(`${file}: line 1 is not a key (expected 32 bytes as base64 or base64url); the file is left untouched`);
    expect(await modeOf(file)).toBe("644");
  });

  // Kubernetes mounts a secret as a link to a link: secret.key -> ..data/secret.key, ..data -> ..2026_12_16_20_00_00.123456789.
  // On Linux a link itself has mode 0777: taken for the mode of the file, it would refuse every linked key file.
  it.skipIf(!posix)("a key file behind links, as in a mounted secret, is judged by the permissions of the file, not by those of the links", async () => {
    const version = join(dir, "..2026_12_16_20_00_00.123456789");
    const target = join(version, "secret.key");
    const file = join(dir, "secret.key");
    await mkdir(version);
    await writeFile(target, `${KEY_BASE64}\n`, { mode: 0o600 });
    await symlink(basename(version), join(dir, "..data"));
    await symlink(join("..data", "secret.key"), file);
    expect((await loadKeyFile(file)).map((key) => key.id)).toEqual(["630dcd29"]);
    expect(await modeOf(target)).toBe("600");
    // Readable by others: the file behind the links is closed
    await chmod(target, 0o644);
    expect((await loadKeyFile(file)).map((key) => key.id)).toEqual(["630dcd29"]);
    expect(await modeOf(target)).toBe("600");
  });

  // On Windows the mode says nothing about who may write: stat reports 0666 for every file that is not read-only and
  // 0444 for one that is (libuv, src/win/fs.c). Judged by it, every key file there would be refused. The test runs
  // where files have such modes and only tells the package that it is on Windows.
  it.skipIf(!posix)("on Windows the mode decides nothing: a key file is read whatever stat reports for it, and left as it is", async () => {
    const file = join(dir, "secret.key");
    await writeFile(file, `${KEY_BASE64}\n`);
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    if (!platform) throw new Error("process.platform cannot be replaced");
    const seen: string[] = [];
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      for (const mode of ["666", "644", "444"]) {
        await chmod(file, Number.parseInt(mode, 8));
        const ids = (await loadKeyFile(file).catch(() => [])).map((key) => key.id);
        seen.push(`${mode}: read ${ids.join() || "nothing"}, then ${await modeOf(file)}`);
      }
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    expect(process.platform).not.toBe("win32");
    expect(seen).toEqual(["666: read 630dcd29, then 666", "644: read 630dcd29, then 644", "444: read 630dcd29, then 444"]);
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
    // The system's error with the path: not a file that was missing, and so not one that went missing either
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "EACCES", message: expect.stringContaining(file) });
    await chmod(file, 0o600);
    expect((await readFile(file, "utf8")).trim()).toBe(KEY_BASE64);
  });

  // Mode 000 keeps the system from writing the file as well; with 0200 only the code stands between it and a new key
  it.skipIf(!posix || process.getuid?.() === 0)("Angriff: a key file that can be written but not read is not replaced by a new key", async () => {
    const file = join(dir, "secret.key");
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    await chmod(file, 0o200);
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "EACCES", message: expect.stringContaining(file) });
    await chmod(file, 0o600);
    expect((await readFile(file, "utf8")).trim()).toBe(KEY_BASE64);
  });

  it.skipIf(!posix)("a link that leads back to itself in the place of the key file is the system's error (ELOOP), with the path", async () => {
    const file = join(dir, "secret.key");
    await symlink("secret.key", file);
    await expect(loadKeyFile(file)).rejects.toMatchObject({ code: "ELOOP", message: expect.stringContaining(file) });
  });

  // To the system the file is missing when it is opened and there when it is created
  it.skipIf(!posix)("a link that leads nowhere in the place of the key file is refused as what it is, and no key file is created where it points", async () => {
    const file = join(dir, "secret.key");
    await symlink(join(dir, "elsewhere", "secret.key"), file);
    expect(await refusalOf(file)).toBe(
      `${file}: the key file cannot be opened although it is there or was just created: a link that leads nowhere, or a file that disappeared while it was being created`,
    );
    await expect(stat(join(dir, "elsewhere"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("Angriff: a path that is a folder is an error, not a new key", async () => {
    await expect(loadKeyFile(dir)).rejects.toThrow();
  });
});

// A key is a line of 45 bytes. What is far larger is no key file, and read whole it would take the memory of the app.
describe("Key file that is too large", () => {
  const LIMIT = 64 * 1024;
  const tooLarge = (file: string) => `${file}: the key file is larger than 64 KiB, which no key file is; nothing of it was used`;

  it("a key file of 64 KiB is read, one byte more is refused", async () => {
    const file = join(dir, "secret.key");
    const keys = `${KEY_BASE64}\n`;
    // Empty lines do not count, so the file stays a key file up to the limit
    await writeFile(file, keys.padEnd(LIMIT, "\n"), { mode: 0o600 });
    expect((await loadKeyFile(file)).map((key) => key.id)).toEqual(["630dcd29"]);
    await writeFile(file, keys.padEnd(LIMIT + 1, "\n"));
    expect(await refusalOf(file)).toBe(tooLarge(file));
    expect(await readFile(file, "utf8")).toHaveLength(LIMIT + 1);
  });

  it.skipIf(!posix)(
    "Angriff: a file of 256 MiB in the place of the key file is refused once 64 KiB of it are read, instead of being read into memory",
    async () => {
      const file = join(dir, "secret.key");
      await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
      // Nothing but the first line is on the disk: the rest reads as zeros
      await truncate(file, 256 * 1024 * 1024);
      const [before, memory] = [performance.now(), process.memoryUsage().rss];
      expect(await refusalOf(file)).toBe(tooLarge(file));
      // Read whole, the file takes its size in memory, and as much again as text
      const megabytes = Math.round((process.memoryUsage().rss - memory) / 1024 / 1024);
      expect({ underOneSecond: performance.now() - before < 1000, under64Megabytes: megabytes < 64 }).toEqual({ underOneSecond: true, under64Megabytes: true });
    },
  );

  // The size the system reports says nothing: it is 0 for this file, which gives eight bytes for every page of the
  // address space and so does not end. A link is all it takes, and the file is the app's own, with mode 0400. The
  // system refuses a read of it that is no multiple of eight bytes (EINVAL), such as the one for 64 KiB and one byte.
  it.skipIf(process.platform !== "linux")(
    "Angriff: a link to a file without end that reports no size (/proc/self/pagemap) is refused at once, with no more than 64 KiB read",
    async ({ skip }) => {
      const pagemap = await open("/proc/self/pagemap", "r").catch(() => undefined);
      skip(pagemap === undefined, "cannot open /proc/self/pagemap here");
      const { size } = (await pagemap?.stat()) ?? {};
      await pagemap?.close();
      const file = join(dir, "secret.key");
      await symlink("/proc/self/pagemap", file);
      const before = performance.now();
      const refused = (await refusalOf(file)).replace(file, "<file>");
      expect({ size, refused, underOneSecond: performance.now() - before < 1000 }).toEqual({
        size: 0,
        refused: expect.stringMatching(/^<file>: (EINVAL: .*read|the key file is larger than 64 KiB)/),
        underOneSecond: true,
      });
    },
  );
});
