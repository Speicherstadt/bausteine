import { spawnSync } from "node:child_process";
import { constants, readdirSync, readlinkSync } from "node:fs";
import { chmod, chown, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile } from "./key-file.ts";
import { KEY_BASE64, OTHER_USER, refusedAsUnmapped } from "./test-helpers.ts";

/*
 * A user namespace, as a container without root has one, shows every user it does not map as one uid (65534 unless
 * the host says otherwise). An app that appears as that uid itself sees the file of any such user as its own, while
 * the system keeps the two apart: the other user writes the file, the app does not. The first tests tell the package
 * what a namespace would show and let the system judge the file for real, so they run without root; the ones below
 * them start the app in user namespaces and need root.
 */

/** The owner every open file reports, in place of its own; undefined leaves it as it is */
let ownerShown: number | undefined;
/** What /proc/sys/kernel/overflowuid holds, in place of what it does; "missing" for a system without /proc */
let overflowShown: string | undefined;
/** The code the question to the system fails with, in place of asking; undefined asks */
let askingFailsWith: string | undefined;
/** What the system was asked about open files: the path and the flags of each open through /proc/self/fd */
let asked: { path: string; flags: number }[] = [];
/** The number of the file that was opened last, as /proc/self/fd names it */
let lastOpened: number | undefined;

vi.mock("node:fs", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs")>();
  return {
    ...real,
    readFileSync: ((...args: Parameters<typeof real.readFileSync>) => {
      if (args[0] !== "/proc/sys/kernel/overflowuid" || overflowShown === undefined) return real.readFileSync(...args);
      if (overflowShown === "missing") throw Object.assign(new Error("ENOENT: no such file or directory, open"), { code: "ENOENT" });
      return overflowShown;
    }) as typeof real.readFileSync,
  };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const [path, flags] = args;
      if (String(path).startsWith("/proc/self/fd/")) {
        asked.push({ path: String(path), flags: Number(flags) });
        if (askingFailsWith) throw Object.assign(new Error(`${askingFailsWith}: open`), { code: askingFailsWith });
        return real.open(...args);
      }
      const handle = await real.open(...args);
      lastOpened = handle.fd;
      const stat = handle.stat.bind(handle);
      handle.stat = (async () => {
        const info = await stat();
        return ownerShown === undefined ? info : Object.assign(info, { uid: ownerShown });
      }) as typeof handle.stat;
      return handle;
    },
  };
});

const linux = process.platform === "linux";
const asRoot = linux && process.getuid?.() === 0;
/** A user who is neither root nor OTHER_USER; needs no entry in the list of users */
const THIRD_USER = 65533;
/** The key another user puts in the place of the app's; its id is 456a0498 */
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  file = join(dir, "secret.key");
});
afterEach(async () => {
  ownerShown = undefined;
  overflowShown = undefined;
  askingFailsWith = undefined;
  asked = [];
  lastOpened = undefined;
  vi.restoreAllMocks();
  // Nothing happens where nothing is mounted
  spawnSync("umount", [join(dir, "mount")]);
  await rm(dir, { recursive: true, force: true });
});

/** One start of the app: the ids of its keys, or why the start was refused */
const start = (): Promise<string> =>
  loadKeyFile(file).then(
    (keys) => keys.map((key) => key.id).join(),
    (error: Error) => `refused: ${error.message.replace(file, "<file>")}`,
  );

/** How many files below the folder of the test this process has open, as the system counts them */
const openFiles = (): number =>
  readdirSync("/proc/self/fd").filter((fd) => {
    try {
      return readlinkSync(`/proc/self/fd/${fd}`).startsWith(dir);
    } catch {
      // Gone between the listing and the look: the file readdirSync itself had open
      return false;
    }
  }).length;

/** The app runs as `app`, and every file shows `owner` as its owner */
const shown = (owner: number, app: number) => {
  ownerShown = owner;
  vi.spyOn(process, "geteuid").mockReturnValue(app);
};

describe.runIf(linux)("Key file that shows the uid of the app, as a user namespace shows every user it does not map", () => {
  // A file of root that everyone may read stands for the file of the other user: the system does not take a process
  // without root for its owner. Root itself may do with every file what its owner may, so this shows nothing as root.
  it.skipIf(asRoot)("Angriff: a key file that shows the uid of the app but is another user's is refused, before anything of it is used", async () => {
    await symlink("/etc/passwd", file);
    shown(65534, 65534);
    // Taken for the app's own, the file would be read and refused for its first line, which is no key
    expect(await start()).toBe(refusedAsUnmapped(65534, "EPERM"));
    // The system is asked about the file that was opened, not about the path, and for nothing but the right of an owner
    expect(asked).toEqual([{ path: `/proc/self/fd/${lastOpened}`, flags: constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOATIME }]);
  });

  it("a key file of an app that does run as uid 65534 is its own: the system is asked at both looks and takes the app for the owner", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(65534, 65534);
    expect(await start()).toBe("630dcd29");
    expect(asked.map(({ path }) => path)).toEqual([`/proc/self/fd/${lastOpened}`, `/proc/self/fd/${lastOpened}`]);
  });

  it("the file the system is asked through is closed again, whether the start runs or the key file is refused for what it holds", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(65534, 65534);
    const results = new Set<string>();
    for (let starts = 0; starts < 20; starts++) results.add(await start());
    expect({ results: [...results], asked: asked.length, open: openFiles() }).toEqual({ results: ["630dcd29"], asked: 40, open: 0 });
    await writeFile(file, "not a key\n");
    expect({ result: await start(), asked: asked.length, open: openFiles() }).toEqual({
      result: "refused: <file>: line 1 is not a key (expected 32 bytes as base64 or base64url); the file is left untouched",
      asked: 42,
      open: 0,
    });
  });

  // Only Linux has O_NOATIME and /proc/self/fd as they are used here
  it.for(["darwin", "freebsd"])("on %s the system is not asked: a key file that shows the uid of the app is the app's", async (name) => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(65534, 65534);
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    if (!platform) throw new Error("process.platform cannot be replaced");
    try {
      Object.defineProperty(process, "platform", { ...platform, value: name });
      expect({ result: await start(), asked }).toEqual({ result: "630dcd29", asked: [] });
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it.for([
    { case: "the app runs as another uid than the files of unmapped users show", owner: 1000, app: 1000 },
    { case: "the file is root's", owner: 0, app: 65534 },
    { case: "the app runs as root", owner: 0, app: 0 },
  ])("where $case, there is nothing to tell apart and the system is not asked", async ({ owner, app }) => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(owner, app);
    expect({ result: await start(), asked }).toEqual({ result: "630dcd29", asked: [] });
  });

  it("Angriff: where the system cannot be asked (no /proc), a key file that shows the uid of unmapped users is refused, not taken on trust", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(65534, 65534);
    overflowShown = "missing";
    askingFailsWith = "ENOENT";
    expect(await start()).toBe(refusedAsUnmapped(65534, "ENOENT"));
  });

  // /proc/sys/kernel/overflowuid: the host may have chosen another uid for the users a namespace does not map
  it("the uid of unmapped users is the one the host has set: only an app that runs as that one has the system asked", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    overflowShown = "4000\n";
    shown(65534, 65534);
    expect({ result: await start(), asked: asked.length }).toEqual({ result: "630dcd29", asked: 0 });
    shown(4000, 4000);
    askingFailsWith = "EPERM";
    expect({ result: await start(), asked: asked.length }).toEqual({ result: refusedAsUnmapped(4000, "EPERM"), asked: 1 });
  });
});

// The real thing: the app as a process of its own in a user namespace, and a file that does belong to another user.
// The file is read through a read-only mount: where it could be written, the start fails anyway, at the chmod (EPERM).
// Each test starts several processes and mounts a file system, which takes its time on a machine under load
describe.runIf(asRoot)("Key file in a user namespace", { timeout: 60_000 }, () => {
  /** The user namespaces an app appears as uid 65534 in: `unshare` with these arguments */
  const NAMESPACES = [
    { namespace: "that maps no user at all", mapping: [] },
    { namespace: "that maps the user nobody alone", mapping: ["--map-user=65534", "--map-group=65534"] },
  ];
  const asOther = ["setpriv", `--reuid=${OTHER_USER}`, `--regid=${OTHER_USER}`, "--clear-groups"];
  /** One start of the app as OTHER_USER in a process of its own, inside a new user namespace: who it appears as and what came of the start */
  const startIn = (mapping: string[], path: string): { euid?: number; result?: string; failed?: string } => {
    const script =
      "import(process.env.KEY_FILE_MODULE).then(({ loadKeyFile }) => loadKeyFile(process.env.KEY_FILE))" +
      ".then((keys) => keys.map((key) => key.id).join(), (error) => 'refused: ' + error.message.replace(process.env.KEY_FILE, '<file>'))" +
      ".then((result) => console.log(JSON.stringify({ euid: process.geteuid(), result })))";
    const env = { PATH: process.env.PATH ?? "", KEY_FILE_MODULE: join(import.meta.dirname, "key-file.ts"), KEY_FILE: path };
    const done = spawnSync(asOther[0] as string, [...asOther.slice(1), "unshare", "--user", ...mapping, process.execPath, "-e", script], {
      encoding: "utf8",
      env,
    });
    try {
      return JSON.parse(done.stdout.trim().split("\n").at(-1) ?? "");
    } catch {
      return { failed: `${done.stdout}${done.stderr}`.trim() };
    }
  };
  /** Why the app cannot be started in such a namespace here, or undefined if it can */
  const namespaceRefusal = (mapping: string[]): string | undefined => {
    const args = [...asOther.slice(1), "unshare", "--user", ...mapping, process.execPath];
    if (spawnSync(asOther[0] as string, [...args, "-e", "0"]).status !== 0)
      return "cannot run this runtime as another user in a user namespace here (setpriv, unshare)";
    const loaded = spawnSync(asOther[0] as string, [...args, "-e", "import(process.env.KEY_FILE_MODULE).catch(() => process.exit(1))"], {
      env: { PATH: process.env.PATH ?? "", KEY_FILE_MODULE: join(import.meta.dirname, "key-file.ts") },
    });
    return loaded.status === 0 ? undefined : "the other user cannot load the package from here";
  };
  /** A key file of `owner` that everyone may read, behind a read-only mount; undefined where nothing can be mounted */
  const mounted = async (owner: number, key: string): Promise<string | undefined> => {
    await chmod(dir, 0o755);
    const mount = join(dir, "mount");
    await mkdir(mount);
    if (spawnSync("mount", ["-t", "tmpfs", "-o", "mode=755", "tmpfs", mount]).status !== 0) return undefined;
    await writeFile(join(mount, "secret.key"), `${key}\n`);
    await chmod(join(mount, "secret.key"), 0o644);
    await chown(join(mount, "secret.key"), owner, owner);
    expect(spawnSync("mount", ["-o", "remount,ro", mount], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" });
    return join(mount, "secret.key");
  };

  it.for(NAMESPACES)(
    "Angriff: in a user namespace $namespace, the key file of another user shows the uid of the app, and the app does not take that user's key",
    async ({ mapping }, { skip }) => {
      const refusal = namespaceRefusal(mapping);
      skip(refusal !== undefined, refusal);
      const path = await mounted(THIRD_USER, OTHER_KEY_BASE64);
      skip(path === undefined, "cannot mount a tmpfs here");
      // Without the refusal the start runs with the key the other user knows (456a0498), who can replace it at any time
      expect(startIn(mapping, path as string)).toEqual({ euid: 65534, result: refusedAsUnmapped(65534, "EPERM") });
    },
  );

  it.for(NAMESPACES)("in a user namespace $namespace, an app that appears as uid 65534 reads the key file that is its own", async ({ mapping }, { skip }) => {
    const refusal = namespaceRefusal(mapping);
    skip(refusal !== undefined, refusal);
    const path = await mounted(OTHER_USER, KEY_BASE64);
    skip(path === undefined, "cannot mount a tmpfs here");
    expect(startIn(mapping, path as string)).toEqual({ euid: 65534, result: "630dcd29" });
  });
});
