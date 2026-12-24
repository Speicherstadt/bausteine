import { spawnSync } from "node:child_process";
import { chmod, chown, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KEY_BASE64, OTHER_USER, refusedAsNotOwn, refusedAsUnanswered, refusedForWant } from "./test-helpers.ts";

/*
 * The real thing to key-file-namespace.test.ts: the app as a process of its own in a user namespace, and a file that
 * does belong to another user. Needs root, to start a process as another user and to mount. A foreign file is read
 * through a read-only mount: where it could be written, the start fails anyway, at the chmod (EPERM).
 */

const asRoot = process.platform === "linux" && process.getuid?.() === 0;
/** Bun does not start without /proc, so what an app without /proc is told shows under Node only */
const bun = process.versions.bun !== undefined;
/** A user who is neither root nor OTHER_USER; needs no entry in the list of users */
const THIRD_USER = 65533;
/** The key another user puts in the place of the app's; its id is 456a0498 */
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");
const MODULE = join(import.meta.dirname, "key-file.ts");
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  // Others must be able to pass through to the file
  await chmod(dir, 0o755);
  file = join(dir, "secret.key");
});
afterEach(async () => {
  // Nothing happens where nothing is mounted
  spawnSync("umount", [join(dir, "mount")]);
  await rm(dir, { recursive: true, force: true });
});

/** The command that runs what follows it as the user `uid`, without the rights of root */
const as = (uid: number) => ["setpriv", `--reuid=${uid}`, `--regid=${uid}`, "--clear-groups"];
/** The command that runs what follows it with a view of the mounts of its own, changed by `script` (sh) */
const withMounts = (script: string) => ["unshare", "--mount", "sh", "-ec", `${script}\nexec "$@"`, "sh"];
/** The user namespaces an app appears as uid 65534 in: `unshare` with these arguments */
const NAMESPACES = [
  { namespace: "that maps no user at all", mapping: [] },
  { namespace: "that maps the user nobody alone", mapping: ["--map-user=65534", "--map-group=65534"] },
];
const inNamespace = (mapping: string[] = []) => [...as(OTHER_USER), "unshare", "--user", ...mapping];
/** Over /proc lies a folder that holds nothing */
const WITHOUT_PROC = "mount -t tmpfs none /proc";
/** Over /proc lies a folder of files of OTHER_USER, one for each number an open file may have */
const WITH_FILES_FOR_PROC = `${WITHOUT_PROC}; mkdir -p /proc/self/fd; for fd in $(seq 0 99); do echo x > /proc/self/fd/$fd; done; chown -R ${OTHER_USER}:${OTHER_USER} /proc/self; chmod -R a+rX /proc`;

type Started = { euid?: number; result?: string; code?: string; failed?: string };
const LOAD = "import(process.env.KEY_FILE_MODULE).then(({ loadKeyFile }) => loadKeyFile(process.env.KEY_FILE))";
const REPORT =
  ".then((keys) => ({ result: keys.map((key) => key.id).join() }), (error) => ({ result: 'refused: ' + error.message.replace(process.env.KEY_FILE, '<file>'), code: error.code }))" +
  ".then((outcome) => console.log(JSON.stringify({ euid: process.geteuid(), ...outcome })))";

/** One start of the app in a process of its own, begun with the command `prefix`: who it appears as and what came of the start; `script` runs in place of the plain start */
const startBehind = (prefix: string[], path: string, script = `${LOAD}${REPORT}`): Started => {
  const [command, ...args] = [...prefix, process.execPath, "-e", script];
  const done = spawnSync(command as string, args, { encoding: "utf8", env: { PATH: process.env.PATH ?? "", KEY_FILE_MODULE: MODULE, KEY_FILE: path } });
  try {
    return JSON.parse(done.stdout.trim().split("\n").at(-1) ?? "");
  } catch {
    return { failed: `${done.stdout}${done.stderr}`.trim() };
  }
};

/** Why the app cannot be started behind `prefix` here, or undefined if it can */
const startRefusal = (prefix: string[]): string | undefined => {
  const loaded = startBehind(prefix, "", "import(process.env.KEY_FILE_MODULE).then(() => console.log('{}'))");
  return loaded.failed === undefined
    ? undefined
    : `cannot run this runtime and load the package behind "${prefix.join(" ")}" here: ${loaded.failed.slice(0, 200)}`;
};

/** A key file of `owner` that everyone may read, behind a read-only mount; undefined where nothing can be mounted */
const mounted = async (owner: number, key: string): Promise<string | undefined> => {
  const mount = join(dir, "mount");
  await mkdir(mount);
  if (spawnSync("mount", ["-t", "tmpfs", "-o", "mode=755", "tmpfs", mount]).status !== 0) return undefined;
  await writeFile(join(mount, "secret.key"), `${key}\n`);
  await chmod(join(mount, "secret.key"), 0o644);
  await chown(join(mount, "secret.key"), owner, owner);
  expect(spawnSync("mount", ["-o", "remount,ro", mount], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" });
  return join(mount, "secret.key");
};

/** The app holds every file it may open but `free`; the package is loaded before, so that loading needs none */
const withFilesLeft = (free: number) =>
  "const fs = require('node:fs'); const held = [];" +
  `import(process.env.KEY_FILE_MODULE).then(({ loadKeyFile }) => { try { for (;;) held.push(fs.openSync('/dev/null', 'r')); } catch {} for (let n = 0; n < ${free}; n++) fs.closeSync(held.pop()); return loadKeyFile(process.env.KEY_FILE); })` +
  `.finally(() => held.forEach((fd) => fs.closeSync(fd)))${REPORT}`;
/** `prefix`, with room for few open files, so that withFilesLeft takes little time */
const withFewFiles = (prefix: string[]) => [...prefix, "prlimit", "--nofile=64"];

/** A key file of `owner` that nobody else may read, where it can be written */
const ownFile = async (owner: number) => {
  await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
  await chown(file, owner, owner);
};

// Each test starts several processes and mounts a file system, which takes its time on a machine under load
describe.runIf(asRoot)("Key file in a user namespace", { timeout: 60_000 }, () => {
  it.for(NAMESPACES)(
    "Angriff: in a user namespace $namespace, the key file of another user shows the uid of the app, and the app does not take that user's key",
    async ({ mapping }, { skip }) => {
      const refusal = startRefusal(inNamespace(mapping));
      skip(refusal !== undefined, refusal);
      const path = await mounted(THIRD_USER, OTHER_KEY_BASE64);
      skip(path === undefined, "cannot mount a tmpfs here");
      // Without the refusal the start runs with the key the other user knows (456a0498), who can replace it at any time
      expect(startBehind(inNamespace(mapping), path as string)).toEqual({ euid: 65534, result: refusedAsNotOwn(65534) });
    },
  );

  it.for(NAMESPACES)("in a user namespace $namespace, an app that appears as uid 65534 reads the key file that is its own", async ({ mapping }, { skip }) => {
    const refusal = startRefusal(inNamespace(mapping));
    skip(refusal !== undefined, refusal);
    const path = await mounted(OTHER_USER, KEY_BASE64);
    skip(path === undefined, "cannot mount a tmpfs here");
    expect(startBehind(inNamespace(mapping), path as string)).toEqual({ euid: 65534, result: "630dcd29" });
  });

  // As a container runtime masks paths in /proc: what the host shows unmapped users as cannot be read
  it("Angriff: with /proc/sys/kernel/overflowuid masked by an empty file, the app in a user namespace does not take the key of another user either", async ({
    skip,
  }) => {
    const prefix = [...withMounts("mount --bind /dev/null /proc/sys/kernel/overflowuid"), ...inNamespace()];
    const refusal = startRefusal(prefix);
    skip(refusal !== undefined, refusal);
    const path = await mounted(THIRD_USER, OTHER_KEY_BASE64);
    skip(path === undefined, "cannot mount a tmpfs here");
    expect(startBehind(prefix, path as string)).toEqual({ euid: 65534, result: refusedAsNotOwn(65534) });
  });

  it("Angriff: with a folder of the app's files in the place of /proc, the app in a user namespace does not take the key of another user", async ({ skip }) => {
    skip(bun, "Bun does not start without /proc");
    const prefix = [...withMounts(WITH_FILES_FOR_PROC), ...inNamespace()];
    const refusal = startRefusal(prefix);
    skip(refusal !== undefined, refusal);
    const path = await mounted(THIRD_USER, OTHER_KEY_BASE64);
    skip(path === undefined, "cannot mount a tmpfs here");
    // Opened through that folder, some file of the app's own would stand for the key file
    expect(startBehind(prefix, path as string)).toEqual({ euid: 65534, result: refusedAsUnanswered(65534, "it leads to another file") });
  });
});

describe.runIf(asRoot)("Key file of an app the system cannot be asked for", { timeout: 60_000 }, () => {
  it("an app that runs as nobody without /proc is told that the system could not be asked, not that its key file is another user's", async ({ skip }) => {
    skip(bun, "Bun does not start without /proc");
    const prefix = [...withMounts(WITHOUT_PROC), ...as(OTHER_USER)];
    const refusal = startRefusal(prefix);
    skip(refusal !== undefined, refusal);
    await ownFile(OTHER_USER);
    expect(startBehind(prefix, file)).toEqual({ euid: OTHER_USER, result: refusedAsUnanswered(OTHER_USER, "ENOENT"), code: "ENOENT" });
  });

  it("an app with a uid of its own reads its key file without /proc", async ({ skip }) => {
    skip(bun, "Bun does not start without /proc");
    const prefix = [...withMounts(WITHOUT_PROC), ...as(THIRD_USER)];
    const refusal = startRefusal(prefix);
    skip(refusal !== undefined, refusal);
    await ownFile(THIRD_USER);
    expect(startBehind(prefix, file)).toEqual({ euid: THIRD_USER, result: "630dcd29" });
  });

  it("an app that runs as nobody and has no file left to open for the question is told so (EMFILE), not that its key file is another user's", async ({
    skip,
  }) => {
    const fewFiles = withFewFiles(as(OTHER_USER));
    const refusal = startRefusal(fewFiles);
    skip(refusal !== undefined, refusal);
    await ownFile(OTHER_USER);
    // Two files: the key file and the one the system is asked through
    expect(startBehind(fewFiles, file, withFilesLeft(2))).toEqual({ euid: OTHER_USER, result: "630dcd29" });
    expect(startBehind(fewFiles, file, withFilesLeft(1))).toEqual({ euid: OTHER_USER, result: refusedForWant("/proc/self/fd", "EMFILE"), code: "EMFILE" });
  });
});

// Runs without root too, as the app of this process's user: root only lets it run as a user of its own
describe.runIf(process.platform === "linux")("Key file of an app with a uid of its own that has no file left to open", { timeout: 60_000 }, () => {
  it("is told so (EMFILE), not that /proc is missing: without a file left, /proc/sys/kernel/overflowuid cannot be read either", async ({ skip }) => {
    const app = asRoot ? THIRD_USER : (process.geteuid?.() ?? 0);
    skip(app === 0 || app === OTHER_USER, "needs an app whose uid is neither root's nor that of unmapped users");
    const fewFiles = withFewFiles(asRoot ? as(THIRD_USER) : []);
    const refusal = startRefusal(fewFiles);
    skip(refusal !== undefined, refusal);
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    if (asRoot) await chown(file, THIRD_USER, THIRD_USER);
    expect(startBehind(fewFiles, file, withFilesLeft(2))).toEqual({ euid: app, result: "630dcd29" });
    expect(startBehind(fewFiles, file, withFilesLeft(1))).toEqual({ euid: app, result: refusedForWant("/proc/self/fd", "EMFILE"), code: "EMFILE" });
  });
});
