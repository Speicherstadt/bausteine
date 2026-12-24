import { spawnSync } from "node:child_process";
import { chown, mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadKeyFile, refusedAsForeign, startsEnded, WHERE_THE_MODE_DOES_NOT_STAY } from "./test-helpers.ts";

/*
 * A file system that keeps no Unix permissions: the mount gives every file one mode, and chmod reports success and
 * changes nothing. The real thing, not a replaced chmod: an NTFS in a file, mounted with ntfs-3g. It takes root, the
 * right to mount and the NTFS tools; where one of them is missing, the tests are skipped and say which.
 */

const asRoot = process.platform === "linux" && process.getuid?.() === 0;
let dir: string;
let mount: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  mount = join(dir, "mount");
});
afterEach(async () => {
  await startsEnded();
  // Nothing happens where nothing is mounted
  spawnSync("umount", [mount]);
  await rm(dir, { recursive: true, force: true });
});

/** Mounts an empty NTFS at `mount` with these options, which decide the mode of every file; says why where it cannot */
const mountNtfs = async (options: string): Promise<string | undefined> => {
  const image = join(dir, "ntfs.img");
  await mkdir(mount);
  await writeFile(image, "");
  await truncate(image, 8 * 1024 * 1024);
  if (spawnSync("mkfs.ntfs", ["-F", "-Q", image]).status !== 0) return "cannot make an NTFS here (mkfs.ntfs)";
  if (spawnSync("ntfs-3g", ["-o", options, image, mount]).status !== 0) return "cannot mount an NTFS here (ntfs-3g)";
  return undefined;
};

const modeOf = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);

/** One start of the app: the ids of its keys, or why the start was refused */
const start = (file: string): Promise<string> =>
  loadKeyFile(file).then(
    (keys) => keys.map((key) => key.id).join(),
    (error: Error) => `refused: ${error.message.replace(file, "<file>")}`,
  );

/** Two starts with a key file that is not there before the first, and what they leave behind */
const startTwice = async () => {
  const file = join(mount, "data", "secret.key");
  const first = await start(file);
  const created = await readFile(file, "utf8");
  const second = await start(file);
  return { first, second, created, kept: (await readFile(file, "utf8")) === created, mode: await modeOf(file) };
};

/** One key on one line, as loadKeyFile writes it */
const ONE_KEY = /^[A-Za-z0-9+/]{43}=\n$/;

describe.runIf(asRoot)("Key file on a file system that keeps no Unix permissions", () => {
  it.for([
    { options: "fmask=133,dmask=022", mode: "644" },
    { options: "fmask=137,dmask=027", mode: "640" },
    { options: "umask=022", mode: "755" },
  ])(
    "Angriff: other users read the key file of a start where every file has mode $mode, whatever chmod is told: the start creates the file, refuses it, and so does every start after it",
    async ({ options, mode }, { skip }) => {
      const refusal = await mountNtfs(options);
      skip(refusal !== undefined, refusal);
      const { first, second, created, kept, mode: shown } = await startTwice();
      const refused = `refused: <file>: chmod 600 left the key file open to its group or to others (mode 0${mode}). ${WHERE_THE_MODE_DOES_NOT_STAY}`;
      expect({ first, second }).toEqual({ first: refused, second: refused });
      // The file stays, with a key no start has run with: nothing is deleted, and what it holds is in no message
      expect({ created: ONE_KEY.test(created), kept, shown }).toEqual({ created: true, kept: true, shown: mode });
      expect(first).not.toContain(created.trim());
    },
  );

  it("a start where every file has mode 777 creates the key file and refuses it as one others may write: the message says where else the key can come from", async ({
    skip,
  }) => {
    // What ntfs-3g gives without options. chmod 600, which the message asks for first, changes nothing here.
    const refusal = await mountNtfs("rw");
    skip(refusal !== undefined, refusal);
    const { first, second, created, kept, mode } = await startTwice();
    const refused = `refused: <file>: the key file can be written by its group or by others, so the key in it may have been replaced. Make sure it still holds your key, then run chmod 600 on the file (on a read-only file system: where the file can be changed) and start again. ${WHERE_THE_MODE_DOES_NOT_STAY}`;
    expect({ first, second }).toEqual({ first: refused, second: refused });
    expect({ created: ONE_KEY.test(created), kept, mode }).toEqual({ created: true, kept: true, mode: "777" });
  });

  it("where every file belongs to its owner alone (mode 700), the key file is created and read like anywhere else", async ({ skip }) => {
    // Nothing to take away from the group or from others: chmod is not asked, so it does not matter that it would do nothing
    const refusal = await mountNtfs("umask=077");
    skip(refusal !== undefined, refusal);
    const { first, second, created, kept, mode } = await startTwice();
    expect(first).toMatch(/^[0-9a-f]{8}$/);
    expect({ second, created: ONE_KEY.test(created), kept, mode }).toEqual({ second: first, created: true, kept: true, mode: "700" });
  });

  // The mount decides the owner the same way (uid=): chown reports success and changes nothing
  it("a start as root where every file belongs to another user creates the key file and refuses it as that user's: the message says where else the key can come from", async ({
    skip,
  }) => {
    const refusal = await mountNtfs("uid=1000,gid=1000,umask=077");
    skip(refusal !== undefined, refusal);
    const { first, second, created, kept, mode } = await startTwice();
    expect({ first, second }).toEqual({ first: refusedAsForeign(1000, 0), second: refusedAsForeign(1000, 0) });
    expect(first).toContain("keep the key file elsewhere, or provide the key as a secret mounted read-only or from the environment");
    expect({ created: ONE_KEY.test(created), kept, mode }).toEqual({ created: true, kept: true, mode: "700" });
    // What the message advises first changes nothing here
    const file = join(mount, "data", "secret.key");
    await chown(file, 0, 0);
    expect({ uid: (await stat(file)).uid, third: await start(file) }).toEqual({ uid: 1000, third: refusedAsForeign(1000, 0) });
  });
});
