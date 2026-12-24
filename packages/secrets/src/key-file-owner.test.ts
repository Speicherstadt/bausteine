import { spawnSync } from "node:child_process";
import { chmod, chown, mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asUser, KEY_BASE64, loadKeyFile, OTHER_USER, refusedAsForeign, startsEnded, switchRefusal } from "./test-helpers.ts";

/*
 * Whom the key file belongs to: its owner can open it to himself whatever its mode, and put a key of his own into it.
 * The first tests tell the package who owns the file and who the app runs as, so they run without root, as the tests
 * of every pull request do; the ones below them make it true, with chown and a switch of the user, and need root.
 */

/** The owner an open file reports at each look of a start, in place of its own, the last one from then on; undefined leaves that look as it is */
let ownersShown: (number | undefined)[] = [];
/** What chmod does to the open file in place of changing it: nothing, reporting success, or fail with this code; undefined lets it through */
let chmodDoes: "nothing" | { code: string } | undefined;
/** How often the open file was asked to change its permissions */
let chmodAsked = 0;
/** What happens to the file right before its content is read */
let beforeRead: (() => Promise<void>) | undefined;

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const [stat, chmod, read] = [handle.stat.bind(handle), handle.chmod.bind(handle), handle.read.bind(handle)];
      let looks = 0;
      handle.stat = (async () => {
        const info = await stat();
        const uid = ownersShown[Math.min(looks++, ownersShown.length - 1)];
        return uid === undefined ? info : Object.assign(info, { uid });
      }) as typeof handle.stat;
      handle.chmod = async (mode) => {
        chmodAsked += 1;
        if (chmodDoes === "nothing") return;
        if (chmodDoes) throw Object.assign(new Error(`${chmodDoes.code}: fchmod`), { code: chmodDoes.code, syscall: "fchmod" });
        return chmod(mode);
      };
      handle.read = (async (...asked: Parameters<typeof read>) => {
        const change = beforeRead;
        beforeRead = undefined;
        await change?.();
        return read(...asked);
      }) as typeof handle.read;
      return handle;
    },
  };
});

const posix = process.platform !== "win32";
const asRoot = posix && process.getuid?.() === 0;
/** A user who is neither root nor OTHER_USER; needs no entry in the list of users */
const THIRD_USER = 65533;
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  file = join(dir, "secret.key");
});
afterEach(async () => {
  await startsEnded();
  ownersShown = [];
  chmodDoes = undefined;
  chmodAsked = 0;
  beforeRead = undefined;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

const modeOf = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);

/** One start of the app: the ids of its keys, or why the start was refused */
const start = (path = file): Promise<string> =>
  loadKeyFile(path).then(
    (keys) => keys.map((key) => key.id).join(),
    (error: Error) => `refused: ${error.message.replace(path, "<file>")}`,
  );

/** The key the owner of the file puts in the place of the app's; its id is 456a0498 */
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");

describe.skipIf(!posix)("Key file of another user", () => {
  /** Whom the app is said to run as, and who else there is */
  const [APP, STRANGER] = [1000, 1001];

  it.for([
    { mode: "600", looks: "at every look", owners: [STRANGER, STRANGER] },
    { mode: "644", looks: "at every look", owners: [STRANGER, STRANGER] },
    // Given away between the first look and the reading: the file is judged again as it is once it was read
    { mode: "600", looks: "once it was read", owners: [APP, STRANGER] },
    // The other way round: what another user owned when it was opened is not taken in, whoever owns it afterwards
    { mode: "600", looks: "until it was read", owners: [STRANGER, APP] },
  ])(
    "Angriff: a key file (mode $mode) that belongs to another user $looks may hold that user's key, so it is refused and left as it is",
    async ({ mode, owners }) => {
      await writeFile(file, `${KEY_BASE64}\n`);
      await chmod(file, Number.parseInt(mode, 8));
      vi.spyOn(process, "geteuid").mockReturnValue(APP);
      ownersShown = owners;
      const refused = await start();
      expect(refused).toBe(refusedAsForeign(STRANGER, APP));
      expect(refused).not.toContain(KEY_BASE64);
      // Not closed either: what becomes of the file is up to the operator
      expect({ mode: await modeOf(file), content: await readFile(file, "utf8") }).toEqual({ mode, content: `${KEY_BASE64}\n` });
    },
  );

  it("Angriff: an app that runs as root does not take the key file of another user either", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    vi.spyOn(process, "geteuid").mockReturnValue(0);
    ownersShown = [APP, APP];
    expect(await start()).toBe(refusedAsForeign(APP, 0));
  });

  it("a key file that belongs to root is read by an app that runs as another user, as with a mounted secret", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    vi.spyOn(process, "geteuid").mockReturnValue(APP);
    ownersShown = [0, 0];
    expect(await start()).toBe("630dcd29");
  });

  // Windows has no such owners: stat gives uid 0 for every file there, and the process has no geteuid. The test runs
  // where files have owners and only tells the package that it is on Windows.
  it("on Windows the owner decides nothing, like the mode", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    vi.spyOn(process, "geteuid").mockReturnValue(APP);
    ownersShown = [STRANGER, STRANGER];
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    if (!platform) throw new Error("process.platform cannot be replaced");
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      expect(await start()).toBe("630dcd29");
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    expect(process.platform).not.toBe("win32");
  });
});

// An app that runs as root is the usual way to run a container, and root's is the file of a mounted secret
describe.skipIf(!posix)("Key file of root, and an app that runs as root", () => {
  const [ROOT, APP, STRANGER] = [0, 1000, 1001];
  const REFUSED_AS_WRITABLE = "refused: <file>: the key file can be written by its group or by others";
  const refusedAsLeftOpen = (mode: string) => `refused: <file>: chmod 600 left the key file open to its group or to others (mode 0${mode}).`;

  /** How the failure to close a file of root ends, for an app that runs as `app` */
  const ROOTS_AND_OPEN = (app: number) =>
    `The key file belongs to root and is open to its group or to others, which only its owner can change: give the file to the user of the app (chown ${app}), or mount it read-only`;

  /** A key file with this mode (octal), shown to the package as the file of `owner`, for an app that runs as `app` */
  const given = async (mode: string, owner: number, app: number) => {
    await writeFile(file, `${KEY_BASE64}\n`);
    await chmod(file, Number.parseInt(mode, 8));
    ownersShown = [owner];
    vi.spyOn(process, "geteuid").mockReturnValue(app);
  };
  /** The start, with the end of a refusal cut off after `refusal` */
  const startUpTo = async (refusal: string) => (await start()).slice(0, refusal.length);

  it.for(["400", "440", "444"])(
    "Angriff: a key file of another user that nobody may write to (mode %s) is refused: its owner opens it to himself",
    async (mode) => {
      await given(mode, STRANGER, APP);
      expect(await start()).toBe(refusedAsForeign(STRANGER, APP));
      expect(await modeOf(file)).toBe(mode);
    },
  );

  it.for(["660", "664", "666", "620", "602"])(
    "Angriff: a key file of root that its group or others may write to (mode %s) is refused like any other",
    async (mode) => {
      await given(mode, ROOT, APP);
      expect(await startUpTo(REFUSED_AS_WRITABLE)).toBe(REFUSED_AS_WRITABLE);
      expect({ mode: await modeOf(file), chmodAsked }).toEqual({ mode, chmodAsked: 0 });
    },
  );

  it.for(["660", "666", "602"])("Angriff: an app that runs as root refuses a key file its group or others may write to (mode %s)", async (mode) => {
    await given(mode, ROOT, ROOT);
    expect(await startUpTo(REFUSED_AS_WRITABLE)).toBe(REFUSED_AS_WRITABLE);
    expect({ mode: await modeOf(file), chmodAsked }).toEqual({ mode, chmodAsked: 0 });
  });

  it.for(["644", "640", "604"])("Angriff: other users reading the key file of an app that runs as root (mode %s): it is closed for them", async (mode) => {
    await given(mode, ROOT, ROOT);
    expect(await start()).toBe("630dcd29");
    expect({ mode: await modeOf(file), chmodAsked }).toEqual({ mode: "600", chmodAsked: 1 });
  });

  it("Angriff: an app that runs as root refuses a key file whose chmod reports success and changes nothing", async () => {
    await given("644", ROOT, ROOT);
    chmodDoes = "nothing";
    expect(await startUpTo(refusedAsLeftOpen("644"))).toBe(refusedAsLeftOpen("644"));
    expect(await modeOf(file)).toBe("644");
  });

  it("Angriff: a key file of root that others may read is not left open without a word by an app that runs as another user: chmod is tried, and its failure stops the start", async () => {
    await given("644", ROOT, APP);
    chmodDoes = { code: "EPERM" };
    // The system's error alone names neither the file nor a way out
    expect(await start()).toBe(`refused: <file>: EPERM: fchmod. ${ROOTS_AND_OPEN(APP)}`);
    expect({ mode: await modeOf(file), chmodAsked }).toEqual({ mode: "644", chmodAsked: 1 });
  });

  // Not everything chmod refuses with EPERM is the file of another user: a file marked as unchangeable (chattr +i) is its owner's
  it("a key file of the app's own user whose chmod fails with EPERM gets the system's error, without the advice to give the file to the app", async () => {
    await given("644", APP, APP);
    chmodDoes = { code: "EPERM" };
    expect(await start()).toBe("refused: <file>: EPERM: fchmod");
  });

  it("a key file of root whose chmod fails with something else than EPERM gets the system's error too: only EPERM says that the owner is another", async () => {
    await given("644", ROOT, APP);
    chmodDoes = { code: "EIO" };
    expect(await start()).toBe("refused: <file>: EIO: fchmod");
  });

  // Whom the file belongs to is read twice. The advice goes by the file as it was read, like everything after the reading.
  it("a key file that is root's only by the time it is read gets the advice for a file of root when its chmod fails with EPERM", async () => {
    await given("644", APP, APP);
    ownersShown = [APP, ROOT];
    chmodDoes = { code: "EPERM" };
    expect(await start()).toBe(`refused: <file>: EPERM: fchmod. ${ROOTS_AND_OPEN(APP)}`);
  });

  it("Angriff: an app that runs as root refuses a key file that belongs to another user by the time it is read", async () => {
    await given("600", ROOT, ROOT);
    ownersShown = [ROOT, STRANGER];
    expect(await start()).toBe(refusedAsForeign(STRANGER, ROOT));
  });

  it("Angriff: an app that runs as root refuses a key file that others may write to by the time it is read", async () => {
    await given("600", ROOT, ROOT);
    let opened = false;
    beforeRead = async () => {
      await chmod(file, 0o666);
      opened = true;
    };
    expect(await startUpTo(REFUSED_AS_WRITABLE)).toBe(REFUSED_AS_WRITABLE);
    expect({ opened, mode: await modeOf(file), content: await readFile(file, "utf8") }).toEqual({ opened: true, mode: "666", content: `${KEY_BASE64}\n` });
  });
});

// The real thing: files that do belong to another user, and an app that does run as who it is said to
describe.runIf(asRoot)("Key file of another user, with chown", () => {
  /** Whether the user can read the file at all: where a folder above keeps him out, a test would show nothing */
  const reachable = (uid: number, path: string) =>
    asUser(uid, () => stat(path)).then(
      () => true,
      () => false,
    );

  it("Angriff: the user a key file belongs to replaces the key of an app that runs as root", async ({ skip }) => {
    const refusal = switchRefusal(OTHER_USER);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    // Others must be able to pass through to the file
    await chmod(dir, 0o755);
    // As a container that runs as root finds a file mounted from the host: the mode is right, the owner is a host user
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    await chown(file, OTHER_USER, OTHER_USER);
    skip(!(await reachable(OTHER_USER, file)), "the other user cannot reach the temporary folder");

    const first = await start();
    // Nothing in the mode stands in the owner's way
    await asUser(OTHER_USER, () => writeFile(file, `${OTHER_KEY_BASE64}\n`));
    const second = await start();

    // Without the refusal the second start runs with the key the owner knows (456a0498)
    expect({ first, second }).toEqual({ first: refusedAsForeign(OTHER_USER, 0), second: refusedAsForeign(OTHER_USER, 0) });
    expect(await modeOf(file)).toBe("600");
  });

  it("a key file the app created itself is its own, also for an app that has given up the rights of root", async ({ skip }) => {
    const refusal = switchRefusal(OTHER_USER);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    await chmod(dir, 0o755);
    const own = join(dir, "own");
    await mkdir(own);
    await chown(own, OTHER_USER, OTHER_USER);
    skip(!(await reachable(OTHER_USER, own)), "the other user cannot reach the temporary folder");
    const created = join(own, "data", "secret.key");
    const first = await asUser(OTHER_USER, () => start(created));
    expect(first).toMatch(/^[0-9a-f]{8}$/);
    expect(await asUser(OTHER_USER, () => start(created))).toBe(first);
    // The file belongs to whom the process acts as (the effective user), not to whom it was started as
    expect((await stat(created)).uid).toBe(OTHER_USER);
  });

  // What the refusal advises has to lead to a start that runs
  it.for([
    { mode: "644", group: "root's" },
    { mode: "640", group: "the app's" },
    { mode: "600", group: "root's" },
  ])(
    "an app that follows the advice of the refusal and gets the key file (mode $mode, group $group) for its own user starts",
    async ({ mode, group }, { skip }) => {
      const refusal = switchRefusal(OTHER_USER);
      skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
      await chmod(dir, 0o755);
      skip(!(await reachable(OTHER_USER, dir)), "the other user cannot reach the temporary folder");
      const gid = group === "the app's" ? OTHER_USER : 0;
      await writeFile(file, `${KEY_BASE64}\n`);
      await chmod(file, Number.parseInt(mode, 8));
      await chown(file, THIRD_USER, gid);
      // Mode 600 keeps the app from opening the file of another user at all: that is the system's refusal, not the package's
      const first = await asUser(OTHER_USER, () => start());
      expect(first).toBe(mode === "600" ? `refused: EACCES: permission denied, open '<file>'` : refusedAsForeign(THIRD_USER, OTHER_USER));
      await chown(file, OTHER_USER, gid);
      expect(await asUser(OTHER_USER, () => start())).toBe("630dcd29");
      expect(await modeOf(file)).toBe("600");
    },
  );

  // The other owner the package takes, root, is no way out here: on a file system that can be written, the app cannot
  // close a file of root that it reads through its group or as one of the others, and cannot open one that is closed
  it("an app that reads a key file of root through the rights of others, where the file can be written, is told why the file cannot be closed and what to do", async ({
    skip,
  }) => {
    const refusal = switchRefusal(OTHER_USER);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    await chmod(dir, 0o755);
    skip(!(await reachable(OTHER_USER, dir)), "the other user cannot reach the temporary folder");
    await writeFile(file, `${KEY_BASE64}\n`);
    await chmod(file, 0o644);
    expect(await asUser(OTHER_USER, () => start())).toBe(
      `refused: <file>: EPERM: operation not permitted, fchmod. The key file belongs to root and is open to its group or to others, which only its owner can change: give the file to the user of the app (chown ${OTHER_USER}), or mount it read-only`,
    );
    expect(await modeOf(file)).toBe("644");
  });

  it.for([
    { where: "a file system that can be written", readOnly: false },
    // chmod fails there and the file is read as it is: who may read it is the operator's choice, whose key it is, is not
    { where: "a read-only mount", readOnly: true },
  ])("Angriff: an app that runs as one user does not take the key file of another user on $where", async ({ readOnly }, { skip }) => {
    const refusal = switchRefusal(OTHER_USER);
    skip(refusal !== undefined, `cannot run as another user: ${refusal}`);
    await chmod(dir, 0o755);
    const mount = join(dir, "mount");
    await mkdir(mount);
    skip(spawnSync("mount", ["-t", "tmpfs", "-o", "mode=755", "tmpfs", mount]).status !== 0, "cannot mount a tmpfs here");
    try {
      const mounted = join(mount, "secret.key");
      await writeFile(mounted, `${KEY_BASE64}\n`);
      await chmod(mounted, 0o444);
      await chown(mounted, THIRD_USER, THIRD_USER);
      if (readOnly) expect(spawnSync("mount", ["-o", "remount,ro", mount], { encoding: "utf8" })).toMatchObject({ status: 0, stderr: "" });
      // A switch that did not take would let the test run with the rights of root
      expect(await asUser(OTHER_USER, async () => process.geteuid?.())).toBe(OTHER_USER);
      skip(!(await reachable(OTHER_USER, mounted)), "the other user cannot reach the temporary folder");
      expect(await asUser(OTHER_USER, () => start(mounted))).toBe(refusedAsForeign(THIRD_USER, OTHER_USER));
      expect(await modeOf(mounted)).toBe("444");
    } finally {
      spawnSync("umount", [mount]);
    }
  });
});
