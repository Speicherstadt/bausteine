import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdtemp, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadKeyFile } from "./key-file.ts";
import { KEY_BASE64 } from "./test-helpers.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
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

  it.runIf(process.platform !== "win32" && process.getuid?.() === 0 && existsSync("/usr/bin/su"))(
    "Angriff: another user swaps the key file between two starts",
    async ({ skip }) => {
      // The base like /srv: others may pass through, not write
      await chmod(dir, 0o755);
      // Where su or a folder above keeps the other user out, the attack cannot be tried and the test would show nothing
      const reachable = spawnSync("su", ["-s", "/bin/sh", "nobody", "-c", `test -d '${dir}'`]).status === 0;
      skip(!reachable, "the user nobody cannot reach the temporary folder");
      const file = join(dir, "data", "secret.key");
      const first = await loadWithoutUmask(file);
      // The other user removes the key file and leaves one with a key they know
      spawnSync("su", ["-s", "/bin/sh", "nobody", "-c", `rm -f '${file}' && printf '%s\\n' '${KEY_BASE64}' > '${file}'`]);
      const second = await loadKeyFile(file);
      expect(second.id).toBe(first.id);
    },
  );
});
