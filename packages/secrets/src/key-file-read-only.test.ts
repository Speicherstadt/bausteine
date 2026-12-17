import { spawnSync } from "node:child_process";
import { chmod, chown, link, mkdir, mkdtemp, open, readFile, rename, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile } from "./key-file.ts";
import { asUser, KEY_BASE64, OTHER_USER, switchRefusal } from "./test-helpers.ts";

/** The code every chmod fails with, as the system would report it; undefined lets chmod through to the file system */
let chmodFailsWith: string | undefined;
/** What happens when the open file is asked to change its permissions, in place of that: chmod then reports success and changes nothing, as where the mount decides the mode of every file */
let chmodDoesInstead: (() => Promise<void>) | undefined;
/** How often the open file was asked to change its permissions */
let chmodAsked = 0;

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
        chmodAsked += 1;
        if (chmodFailsWith !== undefined) throw chmodFailure("fchmod");
        return chmodDoesInstead ? chmodDoesInstead() : chmod(mode);
      };
      return handle;
    },
  };
});

const posix = process.platform !== "win32";
const asRoot = posix && process.getuid?.() === 0;
let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
  chmodFailsWith = undefined;
  chmodDoesInstead = undefined;
  chmodAsked = 0;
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

/** How both refusals over permissions end: where chmod is no way out, the key comes from somewhere else */
const WHERE_THE_MODE_DOES_NOT_STAY =
  "Where the mode of a file does not stay as set (a file system without Unix permissions, a Kubernetes volume with fsGroup), keep the key file elsewhere, or provide the key as a secret mounted read-only or from the environment";
const REFUSED_AS_WRITABLE = `refused: <file>: the key file can be written by its group or by others, so the key in it may have been replaced. Make sure it still holds your key, then run chmod 600 on the file (on a read-only file system: where the file can be changed) and start again. ${WHERE_THE_MODE_DOES_NOT_STAY}`;
/** The refusal of a key file that chmod left with this mode (octal) */
const refusedAsLeftOpen = (mode: string) =>
  `refused: <file>: chmod 600 left the key file open to its group or to others (mode 0${mode}). ${WHERE_THE_MODE_DOES_NOT_STAY}`;
/** The key another user puts in the place of the app's; its id is 456a0498 */
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");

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

  // Linux answers chmod like this on FAT (fs/fat/file.c, fat_setattr) and on CIFS without Unix extensions
  // (fs/smb/client/inode.c, cifs_setattr_nounix): the mount gives every file one mode. On such a file system, with the
  // file its own start created: key-file-fixed-modes.test.ts.
  it.skipIf(!posix).each(["644", "640", "604", "444", "611"])(
    "Angriff: other users keep reading a key file whose chmod reports success and changes nothing (mode %s), so the start fails",
    async (mode) => {
      const file = join(dir, "secret.key");
      await openKeyFile(file, mode);
      chmodDoesInstead = async () => {};
      const refused = await start(file);
      expect(refused).toBe(refusedAsLeftOpen(mode));
      expect(refused).not.toContain(KEY_BASE64);
      // Asked once, and the file is left as it is
      expect({ chmodAsked, mode: await modeOf(file) }).toEqual({ chmodAsked: 1, mode });
    },
  );

  it.skipIf(!posix)(
    "Angriff: a key file whose chmod changes nothing is refused although a closed file has taken its place at the path: what chmod left is seen on the file that was read",
    async () => {
      const file = join(dir, "secret.key");
      await openKeyFile(file, "644");
      // A second name for the file that is read, to see what becomes of it once the path names another file
      const read = join(dir, "read.key");
      await link(file, read);
      chmodDoesInstead = async () => {
        await writeFile(`${file}.new`, `${OTHER_KEY_BASE64}\n`, { mode: 0o600 });
        await rename(`${file}.new`, file);
      };
      expect(await start(file)).toBe(refusedAsLeftOpen("644"));
      expect({ read: await modeOf(read), atThePath: await modeOf(file) }).toEqual({ read: "644", atThePath: "600" });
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

  // As Kubernetes mounts a secret into a pod: the files belong to root, the path is a link to a link (secret.key ->
  // ..data/secret.key, ..data -> a folder named by the time), and the container sees them read-only. With fsGroup the
  // files get the group of the pod and the right to read for it (pkg/volume/volume_linux.go, roMask 0440).
  it.runIf(asRoot).for([
    { secret: "with defaultMode 0400 and fsGroup", mode: "440", gid: OTHER_USER },
    { secret: "with the default mode and fsGroup", mode: "644", gid: OTHER_USER },
    { secret: "with the default mode, without fsGroup", mode: "644", gid: 0 },
    { secret: "with defaultMode 0444", mode: "444", gid: 0 },
  ])("reads the key of a secret mounted as in Kubernetes ($secret: mode $mode, owned by root) as the user of the pod", async ({ mode, gid }, { skip }) => {
    const refusal = switchRefusal(OTHER_USER);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    await chmod(dir, 0o755);
    const mount = join(dir, "mount");
    await mkdir(mount);
    skip(spawnSync("mount", ["-t", "tmpfs", "-o", "mode=755", "tmpfs", mount]).status !== 0, "cannot mount a tmpfs here");
    try {
      const version = join(mount, "..2026_12_17_10_00_00.123456789");
      const target = join(version, "secret.key");
      const file = join(mount, "secret.key");
      await mkdir(version);
      await openKeyFile(target, mode);
      await chown(target, 0, gid);
      await symlink(basename(version), join(mount, "..data"));
      await symlink(join("..data", "secret.key"), file);
      expect(spawnSync("mount", ["-o", "remount,ro", mount], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" });
      // A switch that did not take would let the test pass with the rights of root
      expect(await asUser(OTHER_USER, async () => process.geteuid?.())).toBe(OTHER_USER);
      const reachable = await asUser(OTHER_USER, () => stat(file)).then(
        () => true,
        () => false,
      );
      skip(!reachable, "the other user cannot reach the temporary folder");
      expect(await asUser(OTHER_USER, () => start(file))).toBe("630dcd29");
      // Left as it is, and root's
      const { mode: after, uid } = await stat(target);
      expect({ mode: (after & 0o777).toString(8), uid }).toEqual({ mode, uid: 0 });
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
