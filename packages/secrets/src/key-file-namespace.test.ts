import { constants, readdirSync, readlinkSync } from "node:fs";
import { mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_BASE64, loadKeyFile, refusedAsMaybeUnmappedRoot, refusedAsNotOwn, refusedAsUnanswered, refusedForWant, startsEnded } from "./test-helpers.ts";

/*
 * A user namespace, as a container without root has one, shows every user it does not map as one uid (65534 unless
 * the host says otherwise). An app that appears as that uid itself sees the file of any such user as its own, while
 * the system keeps the two apart: the other user writes the file, the app does not. So the package asks the system
 * about every file that shows the uid of the app. The tests here tell the package what a namespace would show and what
 * the system answers, so they run without root; key-file-namespace-root.test.ts starts the app in user namespaces.
 */

/** The owner every open file reports, in place of its own; undefined leaves it as it is */
let ownerShown: number | undefined;
/** What /proc/sys/kernel/overflowuid holds, in place of what it does, or the code reading it fails with (ENOENT: no /proc/sys) */
let overflowShown: string | { fails: string } | undefined;
/** The code the question to the system fails with, in place of asking; undefined asks */
let askingFailsWith: string | undefined;
/** The file the question to the system leads to, in place of the open file, as where /proc is not what the system puts there */
let askingLeadsTo: string | undefined;
/** What the file the question leads to reports about itself, in place of its own device or its own number on it */
let askingShows: { dev?: number; ino?: number } | undefined;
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
      if (typeof overflowShown === "string") return overflowShown;
      throw Object.assign(new Error(`${overflowShown.fails}: open`), { code: overflowShown.fails });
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
        if (askingFailsWith) throw Object.assign(new Error(`${askingFailsWith}: open '${String(path)}'`), { code: askingFailsWith });
        const led = await real.open(askingLeadsTo ?? path, flags);
        const stat = led.stat.bind(led);
        led.stat = (async () => Object.assign(await stat(), askingShows)) as typeof led.stat;
        return led;
      }
      const handle = await real.open(...args);
      // The key file, not a folder opened for its fsync
      if (typeof flags !== "number" || (flags & real.constants.O_DIRECTORY) === 0) lastOpened = handle.fd;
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
/** The key another user puts in the place of the app's; its id is 456a0498 */
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  file = join(dir, "secret.key");
});
afterEach(async () => {
  await startsEnded();
  ownerShown = undefined;
  overflowShown = undefined;
  askingFailsWith = undefined;
  askingLeadsTo = undefined;
  askingShows = undefined;
  asked = [];
  lastOpened = undefined;
  vi.restoreAllMocks();
  await rm(dir, { recursive: true, force: true });
});

/** One start of the app: the ids of its keys, or why the start was refused, with the code and the cause of the error */
const started = (): Promise<{ result: string; code?: string; cause?: unknown }> =>
  loadKeyFile(file).then(
    (keys) => ({ result: keys.map((key) => key.id).join() }),
    (error: NodeJS.ErrnoException) => ({ result: `refused: ${error.message.replace(file, "<file>")}`, code: error.code, cause: error.cause }),
  );
const start = async (): Promise<string> => (await started()).result;

/** The app runs as `app`, and every file shows `owner` as its owner */
const shown = (owner: number, app: number) => {
  ownerShown = owner;
  vi.spyOn(process, "geteuid").mockReturnValue(app);
};

/** A key file with the key of another user that shows the uid of the app, `uid`, as the file of an unmapped user does */
const foreignFileShownAs = async (uid: number) => {
  await writeFile(file, `${OTHER_KEY_BASE64}\n`, { mode: 0o600 });
  shown(uid, uid);
};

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

describe.runIf(linux)("Key file that shows the uid of the app: the system is asked whether it is the app's own", () => {
  // A file of root that everyone may read stands for the file of the other user: the system does not take a process
  // without root for its owner. Root itself may do with every file what its owner may, so this shows nothing as root.
  it.skipIf(asRoot)("Angriff: a key file that shows the uid of the app but is another user's is refused, before anything of it is used", async () => {
    await symlink("/etc/passwd", file);
    shown(65534, 65534);
    // Taken for the app's own, the file would be read and refused for its first line, which is no key
    expect(await start()).toBe(refusedAsNotOwn(65534));
    // One question was enough
    expect(asked.map(({ path }) => path)).toEqual([`/proc/self/fd/${lastOpened}`]);
  });

  // Which uid unmapped users show is the host's choice, and /proc may say nothing about it or something else: the
  // question does not wait for it
  it.for([
    { uid: 65534, overflow: "65534\n", where: "a host that shows unmapped users as uid 65534" },
    { uid: 12345, overflow: { fails: "ENOENT" }, where: "a host that shows them as another uid, in a container without /proc/sys" },
    { uid: 12345, overflow: "12345\n", where: "a host that shows them as another uid" },
    { uid: 65534, overflow: "", where: "a container that masks /proc/sys/kernel/overflowuid with an empty file" },
    { uid: 65534, overflow: "abc\n", where: "a container whose /proc/sys/kernel/overflowuid holds no number" },
    { uid: 65534, overflow: "12345\n", where: "a container whose /proc/sys/kernel/overflowuid names another uid than the host uses" },
    { uid: 1000, overflow: "65534\n", where: "a host whose answer does not fit what /proc says about unmapped users" },
  ])(
    "Angriff: on $where, a key file that shows uid $uid like the app, and that the system does not take for the app's, is refused",
    async ({ uid, overflow }) => {
      await foreignFileShownAs(uid);
      overflowShown = overflow;
      askingFailsWith = "EPERM";
      expect({ result: await start(), asked: asked.length }).toEqual({ result: refusedAsNotOwn(uid), asked: 1 });
    },
  );

  it.for([65534, 1000])(
    "a key file of an app that runs as uid %i is its own: the system is asked at both looks and takes the app for the owner",
    async (uid) => {
      await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
      shown(uid, uid);
      expect(await start()).toBe("630dcd29");
      // About the file that was opened, not about the path, and for nothing but the right of an owner
      const question = { path: `/proc/self/fd/${lastOpened}`, flags: constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOATIME };
      expect(asked).toEqual([question, question]);
    },
  );

  // Where unmapped users show another uid than 0, a file that shows uid 0 is root's: an app that is not root cannot
  // ask about it (EPERM either way) and takes it as it takes a mounted secret
  it("where unmapped users show uid 65534, an app that is not root takes a key file of root without asking", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(0, 65534);
    overflowShown = "65534\n";
    askingFailsWith = "EPERM";
    expect({ result: await start(), asked }).toEqual({ result: "630dcd29", asked: [] });
  });

  // An app that runs as root asks like any other: CAP_FOWNER is no yes for the file of a user the namespace does not map
  it("an app that runs as root asks about a key file that shows uid 0 at both looks, and reads it as its own", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(0, 0);
    overflowShown = "65534\n";
    expect({ result: await start(), asked: asked.length }).toEqual({ result: "630dcd29", asked: 2 });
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
});

// A host may set kernel.overflowuid to 0: then the file of a user the namespace does not map shows uid 0, as root's does
describe.runIf(linux)("Key file that shows uid 0, where users a user namespace does not map may show uid 0 as well", () => {
  it("Angriff: an app that runs as root refuses a key file that shows uid 0 where the system does not take it for the app's own", async () => {
    await writeFile(file, `${OTHER_KEY_BASE64}\n`, { mode: 0o600 });
    shown(0, 0);
    overflowShown = "0\n";
    askingFailsWith = "EPERM";
    expect({ result: await start(), asked: asked.length }).toEqual({ result: refusedAsNotOwn(0), asked: 1 });
  });

  it.for([
    { overflow: "0\n", what: "names uid 0" },
    { overflow: "", what: "is empty, as when it is masked" },
    { overflow: { fails: "EACCES" }, what: "cannot be read" },
  ])(
    "Angriff: where /proc/sys/kernel/overflowuid $what, an app that is not root refuses a key file that shows uid 0: it cannot ask the system whose it is",
    async ({ overflow }) => {
      await writeFile(file, `${OTHER_KEY_BASE64}\n`, { mode: 0o600 });
      shown(0, 1001);
      overflowShown = overflow;
      expect({ result: await start(), asked: asked.length }).toEqual({ result: refusedAsMaybeUnmappedRoot(1001), asked: 0 });
    },
  );

  // Without /proc/sys only 65534 counts for unmapped users (mayBeUnmapped), so a key file of root is read as before
  it("where there is no /proc/sys, an app that is not root takes a key file of root, as it did before", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(0, 1001);
    overflowShown = { fails: "ENOENT" };
    expect({ result: await start(), asked: asked.length }).toEqual({ result: "630dcd29", asked: 0 });
  });
});

// No /proc (ENOENT), a rule of the system that keeps the app from /proc (EACCES): neither says whose the file is. Without
// a file or memory to spare (SHORT_OF below), nothing can be read that decides in place of an answer.
const NO_ANSWER = ["ENOENT", "EACCES"];
/** The answers of a system that has no file left to open or no memory to spare at the moment */
const SHORT_OF = ["EMFILE", "ENFILE", "ENOMEM"];

describe.runIf(linux)("Key file that shows the uid of the app, where the system gives no answer", () => {
  it.for(NO_ANSWER)(
    "Angriff: without an answer (%s), a key file that shows uid 65534 like the app is refused, not taken on trust, and the refusal says why",
    async (code) => {
      await foreignFileShownAs(65534);
      askingFailsWith = code;
      const { result, code: kept, cause } = await started();
      // Not as the file of another user, which nobody has said it is; the error of the system stays with the refusal
      expect({ result, code: kept, cause: (cause as NodeJS.ErrnoException | undefined)?.code }).toEqual({
        result: refusedAsUnanswered(65534, code),
        code,
        cause: code,
      });
    },
  );

  it.for([
    { uid: 4000, overflow: "4000\n", which: "the uid the host has set for unmapped users" },
    // 65534 is what a host shows them as unless it says otherwise, and what /proc says may not be the host's word
    { uid: 65534, overflow: "4000\n", which: "uid 65534, where /proc names another uid for unmapped users," },
    { uid: 65534, overflow: { fails: "ENOENT" }, which: "uid 65534, without /proc/sys," },
  ])("Angriff: without an answer, a key file that shows $which like the app is refused", async ({ uid, overflow }) => {
    await foreignFileShownAs(uid);
    overflowShown = overflow;
    askingFailsWith = "ENOENT";
    expect(await start()).toBe(refusedAsUnanswered(uid, "ENOENT"));
  });

  // What the host has set is not known then, so any uid may be the one of unmapped users
  it.for([
    { overflow: "", what: "is empty, as when it is masked" },
    { overflow: "abc\n", what: "holds no number" },
    { overflow: "65534 4000\n", what: "holds more than a number" },
    { overflow: { fails: "EACCES" }, what: "cannot be read" },
  ])(
    "Angriff: without an answer and where /proc/sys/kernel/overflowuid $what, a key file that shows the uid of the app is refused whatever the uid",
    async ({ overflow }) => {
      await foreignFileShownAs(1000);
      overflowShown = overflow;
      askingFailsWith = "ENOENT";
      expect(await start()).toBe(refusedAsUnanswered(1000, "ENOENT"));
    },
  );

  it.for(
    NO_ANSWER.flatMap((code) => [
      { code, overflow: "65534\n", where: "a host that shows unmapped users as uid 65534" },
      { code, overflow: { fails: "ENOENT" }, where: "a system without /proc/sys" },
    ]),
  )("without an answer ($code) on $where, an app with a uid of its own reads its key file: no unmapped user shows that uid", async ({ code, overflow }) => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(1000, 1000);
    overflowShown = overflow;
    askingFailsWith = code;
    expect({ result: await start(), asked: asked.length }).toEqual({ result: "630dcd29", asked: 2 });
  });

  // An app that runs as root asks as well; without an answer the uid decides for it as for any other app
  it.for(
    NO_ANSWER.flatMap((code) => [
      { code, overflow: "65534\n", where: "a host that shows unmapped users as uid 65534" },
      { code, overflow: { fails: "ENOENT" }, where: "a system without /proc/sys" },
    ]),
  )("without an answer ($code) on $where, an app that runs as root reads its key file of root, as it did before it asked", async ({ code, overflow }) => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(0, 0);
    overflowShown = overflow;
    askingFailsWith = code;
    expect({ result: await start(), asked: asked.length }).toEqual({ result: "630dcd29", asked: 2 });
  });

  it.for(NO_ANSWER)(
    "Angriff: without an answer (%s), an app that runs as root refuses a key file that shows uid 0 where /proc/sys/kernel/overflowuid names uid 0",
    async (code) => {
      await writeFile(file, `${OTHER_KEY_BASE64}\n`, { mode: 0o600 });
      shown(0, 0);
      overflowShown = "0\n";
      askingFailsWith = code;
      expect({ result: await start(), asked: asked.length }).toEqual({ result: refusedAsUnanswered(0, code), asked: 1 });
    },
  );

  // Without a file left to open, /proc/sys/kernel/overflowuid cannot be read either: what decides without an answer
  // is not there. The start fails, and the refusal says what is missing, not that /proc is.
  it.for(SHORT_OF)("without an answer for want of files or memory (%s), the start fails and says why, also for an app with a uid of its own", async (code) => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    shown(1000, 1000);
    overflowShown = "65534\n";
    askingFailsWith = code;
    const { result, code: kept, cause } = await started();
    expect({ result, code: kept, cause: (cause as NodeJS.ErrnoException | undefined)?.code }).toEqual({
      result: refusedForWant("/proc/self/fd", code),
      code,
      cause: code,
    });
  });

  it.for(SHORT_OF)(
    "where /proc/sys/kernel/overflowuid cannot be read for want of files or memory (%s), an app that is not root fails the start at a key file of root and says why",
    async (code) => {
      await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
      shown(0, 1001);
      overflowShown = { fails: code };
      const { result, code: kept } = await started();
      expect({ result, code: kept }).toEqual({ result: refusedForWant("/proc/sys/kernel/overflowuid", code), code });
    },
  );

  // A /proc that is a folder of files, not what the system puts there: the open succeeds and says nothing
  it("Angriff: where /proc/self/fd leads to another file than the open one, that file being the app's own is no answer", async () => {
    const own = join(dir, "own");
    await writeFile(own, "x\n");
    await foreignFileShownAs(65534);
    askingLeadsTo = own;
    const { result, code } = await started();
    expect({ result, code, open: openFiles() }).toEqual({ result: refusedAsUnanswered(65534, "it leads to another file"), code: undefined, open: 0 });
    // As with every other question without an answer, the uid decides
    shown(1000, 1000);
    expect(await start()).toBe("456a0498");
  });

  // The same file is the same number on the same device; either alone names many files
  it.for([
    { what: "a file with the same number on another device", shows: (own: { dev: number; ino: number }) => ({ dev: own.dev + 1 }) },
    { what: "another file on the same device", shows: (own: { dev: number; ino: number }) => ({ ino: own.ino + 1 }) },
  ])("Angriff: $what is not the open file, and its owner is no answer", async ({ shows }) => {
    await foreignFileShownAs(65534);
    askingShows = shows(await stat(file));
    expect(await start()).toBe(refusedAsUnanswered(65534, "it leads to another file"));
  });
});
