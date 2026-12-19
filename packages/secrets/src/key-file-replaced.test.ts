import { spawnSync } from "node:child_process";
import type { FileHandle } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_BASE64, loadKeyFile, OTHER_USER, refusedAsForeign, startsEnded } from "./test-helpers.ts";

/*
 * The key file is replaced or changed while a start is looking at it: what the start reads, what it judges and what it
 * closes must be one file, as it is when it is read. The package's file system calls are followed here, whether they go
 * through the path or through an open file, and the file is replaced or changed at a fixed step, so each test shows the
 * same on every run.
 */

/** "first step": after the package's first call for the file; "first look": after it first read its content or its permissions; "before read": when it is about to read the content; "empty read": once it has read a file that holds nothing; "before close": when it is about to close the file it opened; "before create": when it is about to write a new key file */
type Moment = "first step" | "first look" | "before read" | "empty read" | "before chmod" | "before close" | "before create";
type Call<A extends unknown[], R> = (...args: A) => Promise<R>;

// Hoisted with the mock below, which is set up before anything else in this file runs
const exchange = vi.hoisted(() => {
  /** What happens to the file at one moment of the next start; taken away once it ran */
  const state: { planned?: { moment: Moment; run: () => Promise<void> }; looks: number; asked: number; closed: number; readAtMost?: number } = {
    looks: 0,
    asked: 0,
    closed: 0,
  };
  const reached = async (moment: Moment) => {
    if (state.planned?.moment !== moment) return;
    const { run } = state.planned;
    state.planned = undefined;
    await run();
  };
  /** The call, with the moments it reaches once it has returned */
  const followed =
    <A extends unknown[], R>(call: Call<A, R>, ...moments: Moment[]): Call<A, R> =>
    async (...args) => {
      const result = await call(...args);
      for (const moment of moments) await reached(moment);
      return result;
    };
  /** The call, with the moment it reaches right before it is made */
  const preceded =
    <A extends unknown[], R>(call: Call<A, R>, moment: Moment): Call<A, R> =>
    async (...args) => {
      await reached(moment);
      return call(...args);
    };
  /**
   * The read of an open file, which gives at most `state.readAtMost` bytes at a time, with the moments it reaches:
   * "before read" right before it, "empty read" once the file has given nothing, "first look" once it has returned
   */
  const followedRead = (read: FileHandle["read"]): FileHandle["read"] => {
    let given = 0;
    return (async (buffer: Uint8Array, offset: number, length: number) => {
      await reached("before read");
      const result = await read(buffer, offset, Math.min(length, state.readAtMost ?? length));
      given += result.bytesRead;
      if (given === 0) await reached("empty read");
      await reached("first look");
      return result;
    }) as FileHandle["read"];
  };
  /** The call that closes an open file, counted once it has */
  const counted =
    (close: () => Promise<void>): (() => Promise<void>) =>
    async () => {
      await close();
      state.closed += 1;
    };
  return { state, reached, followed, preceded, followedRead, counted };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const { state, reached, followed, preceded, followedRead, counted } = exchange;
  return {
    ...real,
    readFile: followed(preceded(real.readFile, "before read"), "first step", "first look"),
    stat: followed(real.stat, "first step", "first look"),
    chmod: preceded(real.chmod, "before chmod"),
    open: async (...args: Parameters<typeof real.open>) => {
      // Creating the key file ("wx") and opening a folder for its fsync (O_DIRECTORY) are no looks at the key file
      const [, flags] = args;
      if (flags === "wx") await reached("before create");
      if (flags === "wx" || (typeof flags === "number" && (flags & real.constants.O_DIRECTORY) !== 0)) return real.open(...args);
      const handle = await real.open(...args);
      handle.read = followedRead(handle.read.bind(handle));
      handle.stat = followed(handle.stat.bind(handle), "first look") as typeof handle.stat;
      handle.chmod = preceded(handle.chmod.bind(handle), "before chmod");
      handle.close = counted(preceded(handle.close.bind(handle), "before close"));
      // What the package opens to ask the system about an open file (/proc/self/fd) is no look at the key file: whether
      // it asks depends on who the tests run as
      if (String(args[0]).startsWith("/proc/self/fd/")) state.asked += 1;
      else state.looks += 1;
      await reached("first step");
      return handle;
    },
  };
});

/** The file system as it is, for what the tests themselves do */
const { chmod, chown, link, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const posix = process.platform !== "win32";
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  file = join(dir, "secret.key");
});
afterEach(async () => {
  await startsEnded();
  Object.assign(exchange.state, { planned: undefined, looks: 0, asked: 0, closed: 0, readAtMost: undefined });
  await rm(dir, { recursive: true, force: true });
});

const modeOf = async (path: string) => ((await stat(path)).mode & 0o777).toString(8);

const KEY_ID = "630dcd29";
const OTHER_KEY_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");
const OTHER_ID = "456a0498";
const REFUSED_AS_WRITABLE = "refused: <file>: the key file can be written by its group or by others";

/** One start of the app: the ids of its keys, or why the start was refused */
const start = (): Promise<string> =>
  loadKeyFile(file).then(
    (keys) => keys.map((key) => key.id).join(),
    (error: Error) => `refused: ${error.message.replace(file, "<file>")}`,
  );

/** Puts a key file with this content and mode (octal) at `path`; a file that is there is replaced in one step, as rename does it */
const put = async (path: string, content: string, mode: string) => {
  const fresh = `${path}.new`;
  await writeFile(fresh, content);
  await chmod(fresh, Number.parseInt(mode, 8));
  await rename(fresh, path);
};

/** One start during which the key file is replaced at `moment`; whether it was is part of the answer, so no test passes without the exchange */
const startWithExchange = async (moment: Moment, replacement: { content: string; mode: string }) => {
  let replaced = false;
  exchange.state.planned = {
    moment,
    run: async () => {
      await put(file, replacement.content, replacement.mode);
      replaced = true;
    },
  };
  const result = await start();
  return { replaced, result: result.startsWith(REFUSED_AS_WRITABLE) ? REFUSED_AS_WRITABLE : result };
};

describe.skipIf(!posix)("Key file that is replaced during a start", () => {
  // KEY_BASE64 always stands in the file its group may write: a start that runs with it took the key of a file it had to refuse
  it.for([
    { moment: "first step", first: "660", second: "600" },
    { moment: "first look", first: "660", second: "600" },
    { moment: "first step", first: "600", second: "660" },
    { moment: "first look", first: "600", second: "660" },
  ] as const)(
    "Angriff: a key file with mode $first is replaced by one with mode $second after the $moment of the start: the key and the permissions it is judged by come from one file",
    async ({ moment, first, second }) => {
      const contentOf = (mode: string) => `${mode === "660" ? KEY_BASE64 : OTHER_KEY_BASE64}\n`;
      await put(file, contentOf(first), first);
      const { replaced, result } = await startWithExchange(moment, { content: contentOf(second), mode: second });
      expect(replaced).toBe(true);
      // Either file as a whole: the one that may be written is refused, the other one gives its key
      expect(result).not.toBe(KEY_ID);
      expect([REFUSED_AS_WRITABLE, OTHER_ID]).toContain(result);
    },
  );

  it("Angriff: a key file that is replaced after its permissions were judged is not the one that is closed: the new file keeps its permissions", async () => {
    await put(file, `${KEY_BASE64}\n`, "644");
    // A second name for the file that is read, to see what becomes of it once the path names another file
    const read = join(dir, "read.key");
    await link(file, read);
    const { replaced, result } = await startWithExchange("before chmod", { content: `${OTHER_KEY_BASE64}\n`, mode: "400" });
    expect(replaced).toBe(true);
    expect(result).toBe(KEY_ID);
    // The file that took its place was never judged: a chmod through the path would give its owner the right to write
    expect(await modeOf(file)).toBe("400");
    expect(await modeOf(read)).toBe("600");
  });

  it("Angriff: a key file that is still empty is replaced by one its group may write while the start waits for the key: the new file is judged like any other", async () => {
    await put(file, "", "600");
    const { replaced, result } = await startWithExchange("first look", { content: `${KEY_BASE64}\n`, mode: "660" });
    expect(replaced).toBe(true);
    expect(result).toBe(REFUSED_AS_WRITABLE);
    expect(await modeOf(file)).toBe("660");
  });
});

describe.skipIf(!posix)("Key file whose permissions change during a start", () => {
  /** One start; right before it reads the key file, the file itself gets this mode (octal) and this content, then `more` happens */
  const startWithChange = async (mode: string, content = `${OTHER_KEY_BASE64}\n`, more?: () => Promise<void>) => {
    const inode = (await stat(file)).ino;
    let changed = false;
    exchange.state.planned = {
      moment: "before read",
      run: async () => {
        await chmod(file, Number.parseInt(mode, 8));
        await writeFile(file, content);
        await more?.();
        changed = true;
      },
    };
    const result = await start();
    return { changed, sameFile: (await stat(file)).ino === inode, result, mode: await modeOf(file) };
  };
  const refusalOf = (result: string) => result.slice(0, REFUSED_AS_WRITABLE.length);

  // An open file stays the same file, its permissions and its content do not stay the same: the start has judged the
  // permissions, and whoever may change them opens the file to others before it is read
  it.for([
    { first: "600", second: "666", holding: "another key", content: `${OTHER_KEY_BASE64}\n` },
    { first: "644", second: "666", holding: "another key", content: `${OTHER_KEY_BASE64}\n` },
    { first: "600", second: "660", holding: "another key", content: `${OTHER_KEY_BASE64}\n` },
    { first: "644", second: "660", holding: "another key", content: `${OTHER_KEY_BASE64}\n` },
    // What others wrote does not choose the message either
    { first: "600", second: "666", holding: "no key", content: "not a key\n" },
  ] as const)(
    "Angriff: a key file with mode $first that its group or others may write to (mode $second, holding $holding) by the time it is read is refused and left as it is, not closed",
    async ({ first, second, content }) => {
      await put(file, `${KEY_BASE64}\n`, first);
      const { changed, sameFile, result, mode } = await startWithChange(second, content);
      expect({ changed, sameFile }).toEqual({ changed: true, sameFile: true });
      // Closing the file would hide that others could write to it
      expect({ result: refusalOf(result), mode }).toEqual({ result: REFUSED_AS_WRITABLE, mode: second });
      // What was read before the refusal goes nowhere
      expect(result).not.toContain(content.trim());
      expect(await readFile(file, "utf8")).toBe(content);
    },
  );

  it("Angriff: a key file that others may write to by the time it is read is refused although a closed file has taken its place at the path: the permissions come from the file that was read", async () => {
    await put(file, `${KEY_BASE64}\n`, "600");
    // A second name for the file that is read, to see what becomes of it once the path names another file
    const read = join(dir, "read.key");
    await link(file, read);
    const { changed, sameFile, result } = await startWithChange("666", undefined, () => put(file, `${KEY_BASE64}\n`, "600"));
    expect({ changed, sameFile }).toEqual({ changed: true, sameFile: false });
    expect({ result: refusalOf(result), read: await modeOf(read) }).toEqual({ result: REFUSED_AS_WRITABLE, read: "666" });
  });

  // An empty file gets a moment and another look. The look that saw it open to others must not be the one that grants it.
  it("Angriff: a key file that is still empty and that others may write to by the time it is read is refused at once: closed for them again and with a key in it, it does not get another look", async () => {
    await put(file, "", "600");
    let closedAgain = false;
    const closeAgain = async () => {
      await writeFile(file, `${OTHER_KEY_BASE64}\n`);
      await chmod(file, 0o600);
      closedAgain = true;
    };
    exchange.state.planned = {
      moment: "before read",
      run: async () => {
        await chmod(file, 0o666);
        // Once the start is done with this look, before it could take another
        exchange.state.planned = { moment: "before close", run: closeAgain };
      },
    };
    const result = await start();
    expect({ closedAgain, result: refusalOf(result), mode: await modeOf(file) }).toEqual({ closedAgain: true, result: REFUSED_AS_WRITABLE, mode: "600" });
  });

  it("Angriff: a key file its group or others may write to is refused before anything is read from it: closing it by the time it would be read changes nothing", async () => {
    await put(file, `${KEY_BASE64}\n`, "666");
    const { changed, result, mode } = await startWithChange("600");
    expect({ changed, result: refusalOf(result), mode }).toEqual({ changed: false, result: REFUSED_AS_WRITABLE, mode: "666" });
  });

  // The owner of an open file does not stay the same either. Only root gives a file away, so the test needs root.
  it.runIf(process.getuid?.() === 0)(
    "Angriff: a key file that belongs to another user by the time it is read is refused: the owner too is the one of the file as it was read",
    async () => {
      await put(file, `${KEY_BASE64}\n`, "600");
      const { changed, sameFile, result, mode } = await startWithChange("600", undefined, () => chown(file, OTHER_USER, OTHER_USER));
      expect({ changed, sameFile, mode }).toEqual({ changed: true, sameFile: true, mode: "600" });
      expect(result).toBe(refusedAsForeign(OTHER_USER, 0));
      expect((await stat(file)).uid).toBe(OTHER_USER);
    },
  );

  it("a key file with mode 600 that others may read (mode 644) by the time it is read is closed for them", async () => {
    await put(file, `${KEY_BASE64}\n`, "600");
    const { changed, sameFile, result, mode } = await startWithChange("644");
    expect({ changed, sameFile }).toEqual({ changed: true, sameFile: true });
    expect({ result, mode }).toEqual({ result: OTHER_ID, mode: "600" });
  });
});

describe.skipIf(!posix)("Key file that appears during a start", () => {
  // The other test of two starts at once (key-file.test.ts) leaves the moment to chance; here it is the worst one
  it("a start that is about to create the file when another start has just created it takes the key of that start and overwrites nothing", async () => {
    const { replaced, result } = await startWithExchange("before create", { content: `${OTHER_KEY_BASE64}\n`, mode: "600" });
    expect(replaced).toBe(true);
    expect(result).toBe(OTHER_ID);
    expect(await readFile(file, "utf8")).toBe(`${OTHER_KEY_BASE64}\n`);
  });
});

describe.skipIf(!posix)("Key file, once a start is done with it", () => {
  it("every file a start opened is closed again, whether it gave its key, was closed for others, kept the start waiting or was refused", async () => {
    const outcomes: string[] = [];
    const note = (result: string) => outcomes.push(result.startsWith("refused: ") ? "refused" : result);
    for (const [content, mode] of [
      [`${KEY_BASE64}\n`, "600"],
      [`${KEY_BASE64}\n`, "644"],
      [`${KEY_BASE64}\n`, "660"],
      ["not a key", "600"],
    ] as const) {
      await put(file, content, mode);
      note(await start());
    }
    // Still empty at the first look, with a key at the next one: each look opens the file anew. The key is written once
    // the start has read the empty file, not after some time, so the first look is an empty one on every run.
    await put(file, "", "600");
    let written = false;
    exchange.state.planned = {
      moment: "empty read",
      run: async () => {
        await writeFile(file, `${KEY_BASE64}\n`);
        written = true;
      },
    };
    note(await start());
    expect(written).toBe(true);
    await rm(file);
    await mkdir(file);
    note(await start());
    expect(outcomes).toEqual([KEY_ID, KEY_ID, "refused", "refused", KEY_ID, "refused"]);
    // Seven looks: one for each start and one more while the file was empty. Closed is every file that was opened,
    // those the system was asked through as well.
    const { looks, asked, closed } = exchange.state;
    expect({ looks, closed }).toEqual({ looks: 7, closed: 7 + asked });
  });
});

describe.skipIf(!posix)("Key file that is read in pieces", () => {
  // A read gives what is there at the moment, not what was asked for, as on a network file system
  it("a key file the system hands out seven bytes at a time is read to its end", async () => {
    await put(file, `${OTHER_KEY_BASE64}\n\n${KEY_BASE64}\n`, "600");
    exchange.state.readAtMost = 7;
    expect(await start()).toBe(`${OTHER_ID},${KEY_ID}`);
  });
});

describe.skipIf(!posix)("Key file that is no file", () => {
  /** The start, given two seconds: reading a FIFO nobody writes to waits for a writer for ever */
  const startInTime = () => Promise.race([start(), sleep(2000).then(() => "still waiting after two seconds")]);

  it("Angriff: a FIFO in the place of the key file is refused at once, instead of keeping the start waiting for whoever writes a key into it", async () => {
    expect(spawnSync("mkfifo", ["-m", "600", file]).status).toBe(0);
    expect(await startInTime()).toBe("refused: <file>: the key file is not a regular file; nothing was read from it");
  });

  // The second look at the permissions would not notice: it says nothing about what kind of file was opened
  it("Angriff: a FIFO that a key file takes the place of once the start has opened it is refused all the same: the start judges what it opened", async () => {
    expect(spawnSync("mkfifo", ["-m", "600", file]).status).toBe(0);
    const { replaced, result } = await startWithExchange("first step", { content: `${KEY_BASE64}\n`, mode: "600" });
    expect({ replaced, result }).toEqual({ replaced: true, result: "refused: <file>: the key file is not a regular file; nothing was read from it" });
  });

  it("Angriff: a device or a folder in the place of the key file is refused as what it is", async () => {
    // A link to a device is all a user needs who cannot make a device; /dev/zero would be read without end
    await symlink("/dev/null", file);
    expect(await startInTime()).toBe("refused: <file>: the key file is not a regular file; nothing was read from it");
    await rm(file);
    await mkdir(file);
    expect(await startInTime()).toBe("refused: <file>: the key file is not a regular file; nothing was read from it");
  });

  it("Angriff: a socket in the place of the key file is an error that names the file, not a new key", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(file, resolve));
    try {
      const refused = await startInTime();
      expect(refused).toMatch(/^refused: /);
      expect(refused).toContain("<file>");
      expect((await stat(file)).isSocket()).toBe(true);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
