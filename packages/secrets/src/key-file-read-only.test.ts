import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile } from "./key-file.ts";
import { KEY_BASE64 } from "./test-helpers.ts";

/** The code every chmod fails with, as the system would report it; undefined lets chmod through to the file system */
let chmodFailsWith: string | undefined;

const chmodFailure = (syscall: string, path?: string) =>
  Object.assign(new Error(`${chmodFailsWith}: ${syscall}${path === undefined ? "" : ` '${path}'`}`), { code: chmodFailsWith, syscall, path });

// Both ways to the permissions of a file: chmod through its path and through the open file (fchmod)
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    chmod: async (path: string, mode: number) => {
      if (chmodFailsWith === undefined) return real.chmod(path, mode);
      throw chmodFailure("chmod", path);
    },
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const chmod = handle.chmod.bind(handle);
      handle.chmod = async (mode) => {
        if (chmodFailsWith === undefined) return chmod(mode);
        throw chmodFailure("fchmod");
      };
      return handle;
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

/** A key file that is not closed; everyone can read it unless `mode` (octal) says otherwise, as a mounted secret has it */
const openKeyFile = async (file: string, mode = "444") => {
  await writeFile(file, `${KEY_BASE64}\n`);
  await chmod(file, Number.parseInt(mode, 8));
};

/** One start of the app: the ids of its keys, or why the start was refused */
const start = (file: string): Promise<string> =>
  loadKeyFile(file).then(
    (keys) => keys.map((key) => key.id).join(),
    (error: Error) => `refused: ${error.message.replace(file, "<file>")}`,
  );

const REFUSED_AS_WRITABLE =
  "refused: <file>: the key file can be written by its group or by others, so the key in it may have been replaced. Make sure it still holds your key, then run chmod 600 on the file (on a read-only file system: where the file can be changed) and start again";
/** The key another user puts in the place of the app's; its id is 456a0498 */
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");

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
  // Readable for the group or for everyone is how Kubernetes and Docker mount a secret
  it.skipIf(!posix).each(["444", "440", "644", "640"])("a key file on a read-only file system (mode %s) is read as it is", async (mode) => {
    const file = join(dir, "secret.key");
    await openKeyFile(file, mode);
    chmodFailsWith = "EROFS";
    expect(await start(file)).toBe("630dcd29");
    expect(await modeOf(file)).toBe(mode);
  });

  it.skipIf(!posix).each(["666", "662", "664", "620", "602"])(
    "Angriff: a key file its group or others may write (mode %s) is rewritten through another mount of the volume, so a read-only file system does not excuse it",
    async (mode) => {
      // Read-only is one mount's view: where the same volume is mounted writable, whoever may write the file replaces the key
      const file = join(dir, "secret.key");
      await openKeyFile(file, mode);
      chmodFailsWith = "EROFS";
      expect(await start(file)).toBe(REFUSED_AS_WRITABLE);
      expect(await modeOf(file)).toBe(mode);
    },
  );

  it.skipIf(!posix).each(["EPERM", "EACCES"])(
    "Angriff: other users keep reading a key file that could be closed but is not (%s), so the start fails",
    async (code) => {
      // On a file system that can be written, somebody can close the file. Going on would hide that the key is open.
      const file = join(dir, "secret.key");
      await openKeyFile(file);
      chmodFailsWith = code;
      // The error says which file stays open, which the system's error for an open file leaves out
      await expect(loadKeyFile(file)).rejects.toMatchObject({ code, message: expect.stringContaining(file) });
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

  // The real thing again: one folder mounted twice, writable where it lives and read-only where the app sees it, as
  // `-v volume:/data:ro` gives one container a volume that the host or another container can write
  it.runIf(asRoot)("Angriff: another user rewrites a key file that others may write, through a mount of the volume that is not read-only", async ({ skip }) => {
    const refusal = switchRefusal(OTHER_USER);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    await chmod(dir, 0o755);
    const [volume, view] = [join(dir, "volume"), join(dir, "view")];
    await mkdir(volume);
    await mkdir(view);
    // The app's own key file, left open for everyone: a slip of the operator, a umask of 0
    await openKeyFile(join(volume, "secret.key"), "666");
    skip(spawnSync("mount", ["--bind", volume, view]).status !== 0, "cannot mount a folder a second time here");
    try {
      const readOnly = spawnSync("mount", ["-o", "remount,ro,bind", view], { encoding: "utf8" });
      expect(readOnly).toMatchObject({ status: 0, stderr: "" });
      // A switch that did not take would let root write the file, which shows nothing
      expect(await asUser(OTHER_USER, async () => process.geteuid?.())).toBe(OTHER_USER);
      const reachable = await asUser(OTHER_USER, () => stat(join(volume, "secret.key"))).then(
        () => true,
        () => false,
      );
      skip(!reachable, "the other user cannot reach the temporary folder");

      const first = await start(join(view, "secret.key"));
      // The app cannot change the file, the other user can: not through the app's mount, but through the folder itself
      await expect(asUser(OTHER_USER, () => writeFile(join(view, "secret.key"), `${OTHER_KEY_BASE64}\n`))).rejects.toMatchObject({ code: "EROFS" });
      await asUser(OTHER_USER, () => writeFile(join(volume, "secret.key"), `${OTHER_KEY_BASE64}\n`));
      const second = await start(join(view, "secret.key"));

      // Without the refusal the second start runs with the key the other user knows
      expect({ first, second }).toEqual({ first: REFUSED_AS_WRITABLE, second: REFUSED_AS_WRITABLE });
      // The other user did replace the key: the refusal is all that stands between that key and the app
      expect(await readFile(join(view, "secret.key"), "utf8")).toBe(`${OTHER_KEY_BASE64}\n`);
    } finally {
      spawnSync("umount", [view]);
    }
  });

  // On a file system that can be written the file could be closed, and still not for everyone: chmod keeps out who
  // opens the file from then on, not who has it open
  it.runIf(asRoot)("Angriff: another user who opened a key file that others may write goes on writing to it after it is closed", async ({ skip }) => {
    const refusal = switchRefusal(OTHER_USER);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    await chmod(dir, 0o755);
    const file = join(dir, "secret.key");
    await openKeyFile(file, "666");
    const reachable = await asUser(OTHER_USER, () => stat(file)).then(
      () => true,
      () => false,
    );
    skip(!reachable, "the other user cannot reach the temporary folder");
    // A switch that did not reach the file operations would open the key file with the rights of root, which shows
    // nothing: a file of the owner alone stays shut for the other user
    const closed = join(dir, "closed.key");
    await openKeyFile(closed, "600");
    await expect(asUser(OTHER_USER, () => open(closed, "r+"))).rejects.toMatchObject({ code: "EACCES" });

    // Before the start, while the file is open to everyone
    const held = await asUser(OTHER_USER, () => open(file, "r+"));
    try {
      const first = await start(file);
      const modeAfterStart = await modeOf(file);
      await held.write(`${OTHER_KEY_BASE64}\n`, 0);
      const second = await start(file);

      // Without the refusal the first start closes the file (0600) and the second runs with the key the other user knows
      expect({ first, second, modeAfterStart }).toEqual({ first: REFUSED_AS_WRITABLE, second: REFUSED_AS_WRITABLE, modeAfterStart: "666" });
      // The other user did replace the key: the refusal is all that stands between that key and the app
      expect(await readFile(file, "utf8")).toBe(`${OTHER_KEY_BASE64}\n`);
    } finally {
      await held.close();
    }
  });
});
