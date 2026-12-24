import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEY_BASE64, loadKeyFile, startsEnded } from "./test-helpers.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
  await startsEnded();
  await rm(dir, { recursive: true, force: true });
});

/** loadKeyFile with no umask, as key-file-create.test.ts assumes: only the modes the package asks for keep others out */
const loadWithoutUmask = async (file: string) => {
  const umask = process.umask(0);
  try {
    return await loadKeyFile(file);
  } finally {
    process.umask(umask);
  }
};

const modeOf = async (path: string) => ((await stat(path)).mode & 0o7777).toString(8);

/** A shell command as the user nobody, for the attacks of another user of the machine */
const asNobody = (command: string) => spawnSync("su", ["-s", "/bin/sh", "nobody", "-c", command], { encoding: "utf8" });

const asRootWithSu = process.platform !== "win32" && process.getuid?.() === 0 && existsSync("/usr/bin/su");

describe("Key file, the folders it creates", () => {
  it.skipIf(process.platform === "win32")("Angriff: other users of the machine can replace the key in a folder loadKeyFile created", async () => {
    // In a folder that others can write to, anyone may delete the key file, so the next start makes a new key and every
    // secret of the old one is lost, or put a key file of their own in its place; renaming a parent works the same way
    await loadWithoutUmask(join(dir, "data", "keys", "secret.key"));
    for (const folder of [join(dir, "data"), join(dir, "data", "keys")]) {
      expect({ folder: folder.slice(dir.length), writableByOthers: ((await stat(folder)).mode & 0o022).toString(8) }).toEqual({
        folder: folder.slice(dir.length),
        writableByOthers: "0",
      });
    }
  });

  it.runIf(asRootWithSu)("Angriff: another user swaps the key file between two starts", async ({ skip }) => {
    // The base like /srv: others may pass through, not write
    await chmod(dir, 0o755);
    // Where su or a folder above keeps the other user out, the attack cannot be tried and the test would show nothing
    skip(asNobody(`test -d '${dir}'`).status !== 0, "the user nobody cannot reach the temporary folder");
    const file = join(dir, "data", "secret.key");
    const [first] = await loadWithoutUmask(file);
    // The other user removes the key file and leaves one with a key they know
    asNobody(`rm -f '${file}' && printf '%s\\n' '${KEY_BASE64}' > '${file}'`);
    const [second] = await loadKeyFile(file);
    expect(second.id).toBe(first.id);
  });

  it.skipIf(process.platform === "win32")("Angriff: other users of the machine look into a folder loadKeyFile created", async () => {
    // 0700, not only "not writable": a folder others may enter shows them the name, size and date of the key file, and
    // a key put back with the mode cp leaves (0644) is theirs to read until the next start closes it
    await loadWithoutUmask(join(dir, "one", "secret.key"));
    await loadWithoutUmask(join(dir, "data", "keys", "deep", "secret.key"));
    const created = [join(dir, "one"), join(dir, "data"), join(dir, "data", "keys"), join(dir, "data", "keys", "deep")];
    expect(await Promise.all(created.map(modeOf))).toEqual(["700", "700", "700", "700"]);
  });

  it.runIf(asRootWithSu)("Angriff: another user reads a key that was put back with open permissions", async ({ skip }) => {
    // The base like /srv: others may pass through. loadKeyFile makes "data" below it.
    await chmod(dir, 0o755);
    skip(asNobody(`test -d '${dir}'`).status !== 0, "the user nobody cannot reach the temporary folder");
    const file = join(dir, "data", "secret.key");
    await loadWithoutUmask(file);
    // The operator puts the key back from a backup. Until the next start closes the file, only the folder stands
    // between the key and the other users of the machine.
    await rm(file);
    await writeFile(file, `${KEY_BASE64}\n`);
    await chmod(file, 0o644);
    const listed = asNobody(`ls '${join(dir, "data")}'`);
    const read = asNobody(`cat '${file}'`);
    expect({ listed: listed.stdout.trim(), read: read.stdout.trim() }).toEqual({ listed: "", read: "" });
    expect([listed.status, read.status]).not.toContain(0);
  });

  it.skipIf(process.platform === "win32")("a folder that is already there keeps its permissions, the one of the file and the ones above", async () => {
    // 0775 as with a shared group, 1777 as /tmp: closing such a folder would lock out whoever else uses it
    for (const mode of [0o775, 0o1777, 0o755]) {
      const outer = join(dir, `outer-${mode.toString(8)}`);
      const inner = join(outer, "inner");
      await mkdir(inner, { recursive: true });
      await chmod(outer, mode);
      await chmod(inner, mode);
      // A new file in a folder that is there, then new folders below it, then the first file read again
      await loadWithoutUmask(join(inner, "secret.key"));
      await loadWithoutUmask(join(inner, "new", "deeper", "secret.key"));
      await loadWithoutUmask(join(inner, "secret.key"));
      expect([await modeOf(outer), await modeOf(inner)]).toEqual([mode.toString(8), mode.toString(8)]);
    }
  });
});
