import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile } from "./key-file.ts";
import { KEY_BASE64 } from "./test-helpers.ts";

/** The code every chmod fails with, as the system would report it; undefined lets chmod through to the file system */
let chmodFailsWith: string | undefined;

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    chmod: async (path: string, mode: number) => {
      if (chmodFailsWith === undefined) return real.chmod(path, mode);
      throw Object.assign(new Error(`${chmodFailsWith}: chmod '${path}'`), { code: chmodFailsWith, syscall: "chmod", path });
    },
  };
});

const posix = process.platform !== "win32";
const asRoot = posix && process.getuid?.() === 0;
/** nobody on Linux; any user who is not root and does not own the key file would do */
const OTHER_USER = 65534;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
  chmodFailsWith = undefined;
  await rm(dir, { recursive: true, force: true });
});

const modeOf = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);

/** A key file that everyone can read, as a mounted secret has it */
const openKeyFile = async (file: string) => {
  await writeFile(file, `${KEY_BASE64}\n`);
  await chmod(file, 0o444);
};

/** Runs as another user of the machine, with the rights of root taken away for that time */
const asUser = async <T>(uid: number | undefined, run: () => Promise<T>): Promise<T> => {
  if (uid === undefined) return run();
  process.setegid?.(uid);
  process.seteuid?.(uid);
  try {
    return await run();
  } finally {
    process.seteuid?.(0);
    process.setegid?.(0);
  }
};

/**
 * Why this process may not switch to the user and back, or undefined if it may. Being root is not enough: root without
 * CAP_SETUID and CAP_SETGID is refused (EPERM), and so is root in a user namespace that maps no other user (EINVAL).
 */
const switchRefusal = (uid: number): string | undefined => {
  if (typeof process.seteuid !== "function" || typeof process.setegid !== "function") return "this runtime cannot switch users";
  try {
    process.setegid(uid);
    process.seteuid(uid);
    return process.geteuid?.() === uid ? undefined : "the switch did not take";
  } catch (error) {
    return `the switch was refused (${(error as NodeJS.ErrnoException).code})`;
  } finally {
    // Back to root, which needs no right; if even that fails, the tests after this one must not run as someone else
    process.seteuid(0);
    process.setegid(0);
  }
};

describe("Key file that cannot be closed", () => {
  it.skipIf(!posix)("a key file on a read-only file system is read as it is", async () => {
    const file = join(dir, "secret.key");
    await openKeyFile(file);
    chmodFailsWith = "EROFS";
    expect((await loadKeyFile(file)).map((key) => key.id)).toEqual(["630dcd29"]);
    expect(await modeOf(file)).toBe("444");
  });

  it.skipIf(!posix).each(["EPERM", "EACCES"])(
    "Angriff: other users keep reading a key file that could be closed but is not (%s), so the start fails",
    async (code) => {
      // On a file system that can be written, somebody can close the file. Going on would hide that the key is open.
      const file = join(dir, "secret.key");
      await openKeyFile(file);
      chmodFailsWith = code;
      await expect(loadKeyFile(file)).rejects.toMatchObject({ code });
    },
  );

  // The real thing, not the replaced chmod: a tmpfs that is mounted read-only, as a secret is mounted into a container
  it.runIf(asRoot).for([
    ["root", undefined],
    ["a user who does not own the file", OTHER_USER],
  ] as const)("reads the key from a read-only mount as %s", async ([_who, uid], { skip }) => {
    const refusal = uid === undefined ? undefined : switchRefusal(uid);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    // Others must be able to pass through to the mount
    await chmod(dir, 0o755);
    const mount = join(dir, "mount");
    await mkdir(mount);
    // Without the right to mount, as in most containers, there is no read-only file system to try
    skip(spawnSync("mount", ["-t", "tmpfs", "-o", "mode=755", "tmpfs", mount]).status !== 0, "cannot mount a tmpfs here");
    try {
      const file = join(mount, "secret.key");
      await openKeyFile(file);
      const readOnly = spawnSync("mount", ["-o", "remount,ro", mount], { encoding: "utf8" });
      expect(readOnly).toMatchObject({ status: 0, stderr: "" });
      // A switch that did not take would let the test pass with the rights of root
      expect(await asUser(uid, async () => process.geteuid?.())).toBe(uid ?? 0);
      // Where a folder above keeps the other user out, the file cannot be read at all and the test would show nothing
      const reachable = await asUser(uid, () => stat(file)).then(
        () => true,
        () => false,
      );
      skip(!reachable, "the other user cannot reach the temporary folder");
      expect((await asUser(uid, () => loadKeyFile(file))).map((key) => key.id)).toEqual(["630dcd29"]);
      // Still open: on a mount that could be written, root would have closed it and the other user would have failed
      expect(await modeOf(file)).toBe("444");
    } finally {
      spawnSync("umount", [mount]);
    }
  });
});
