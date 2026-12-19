// A path that goes up (..) out of a linked folder: the system takes ".." from the folder it has reached, through a link
// too (path_resolution(7)), not from the text of the path as resolve does
import type * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_BASE64, loadKeyFile, startsEnded } from "./test-helpers.ts";

/** The folders loadKeyFile called fsync on, as the system names them */
const synced: string[] = [];

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof fs>();
  const open: typeof real.open = async (path, ...rest) => {
    const handle = await real.open(path, ...rest);
    const sync = handle.sync.bind(handle);
    handle.sync = async () => {
      if ((await handle.stat()).isDirectory()) synced.push(await real.realpath(String(path)));
      return sync();
    };
    return handle;
  };
  return { ...real, open };
});

const { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } = await vi.importActual<typeof fs>("node:fs/promises");

let dir: string;
/** <dir>/link/../keys/secret.key, with <dir>/link a link to <dir>/real/sub: to the system <dir>/real/keys/secret.key */
let file: string;
let keys: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "secrets-punkte-")));
  synced.length = 0;
  await mkdir(join(dir, "real", "sub"), { recursive: true });
  await symlink(join(dir, "real", "sub"), join(dir, "link"));
  // Written out: join and resolve would take ".." away before the system sees it
  file = `${dir}/link/../keys/secret.key`;
  keys = join(dir, "real", "keys");
});
afterEach(async () => {
  await startsEnded();
  await rm(dir, { recursive: true, force: true });
});

describe.skipIf(process.platform === "win32")("Key file whose path goes up (..) out of a linked folder", () => {
  it("is read where the system finds it, as before this pull request", async () => {
    await mkdir(keys, { mode: 0o700 });
    await writeFile(join(keys, "secret.key"), `${KEY_BASE64}\n`, { mode: 0o600 });
    const outcome = await loadKeyFile(file).then(
      (ring) => ring.map((key) => key.id).join(),
      (error: Error) => `refused: ${error.message}`,
    );
    expect(outcome).toBe("630dcd29");
  });

  it("is created where the system puts it, and the start goes on", async () => {
    const outcome = await loadKeyFile(file).then(
      (ring) => `${ring.length} key`,
      (error: Error) => `refused: ${error.message}`,
    );
    expect((await stat(join(keys, "secret.key"))).isFile()).toBe(true);
    expect(outcome).toBe("1 key");
  });

  it("makes the folder durable that the key file is in, not the one the text of the path names", async () => {
    // A folder where the text of the path leads, as it may stand there for other reasons
    await mkdir(join(dir, "keys"), { mode: 0o700 });
    await loadKeyFile(file);
    expect(synced).toContain(keys);
  });
});
