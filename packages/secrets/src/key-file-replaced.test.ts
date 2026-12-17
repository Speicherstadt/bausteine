import { spawnSync } from "node:child_process";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile } from "./key-file.ts";
import { KEY_BASE64 } from "./test-helpers.ts";

/*
 * The key file is replaced while a start is looking at it: what the start reads, what it judges and what it closes must
 * be one file. The package's file system calls are followed here, whether they go through the path or through an open
 * file, and the file is replaced at a fixed step, so each test shows the same on every run.
 */

/** "first step": after the package's first call for the file; "first look": after it first read its content or its permissions; "before create": when it is about to write a new key file */
type Moment = "first step" | "first look" | "before chmod" | "before create";
type Call<A extends unknown[], R> = (...args: A) => Promise<R>;

// Hoisted with the mock below, which is set up before anything else in this file runs
const exchange = vi.hoisted(() => {
  /** What happens to the file at one moment of the next start; taken away once it ran */
  const state: { planned?: { moment: Moment; run: () => Promise<void> }; opened: number; closed: number } = { opened: 0, closed: 0 };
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
  const beforeChmod =
    <A extends unknown[], R>(call: Call<A, R>): Call<A, R> =>
    async (...args) => {
      await reached("before chmod");
      return call(...args);
    };
  /** The call that closes an open file, counted once it has */
  const counted =
    (close: () => Promise<void>): (() => Promise<void>) =>
    async () => {
      await close();
      state.closed += 1;
    };
  return { state, reached, followed, beforeChmod, counted };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const { state, reached, followed, beforeChmod, counted } = exchange;
  return {
    ...real,
    readFile: followed(real.readFile, "first step", "first look"),
    stat: followed(real.stat, "first step", "first look"),
    chmod: beforeChmod(real.chmod),
    writeFile: async (...args: Parameters<typeof real.writeFile>) => {
      await reached("before create");
      return real.writeFile(...args);
    },
    open: async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      handle.readFile = followed(handle.readFile.bind(handle), "first look") as typeof handle.readFile;
      handle.stat = followed(handle.stat.bind(handle), "first look") as typeof handle.stat;
      handle.chmod = beforeChmod(handle.chmod.bind(handle));
      handle.close = counted(handle.close.bind(handle));
      state.opened += 1;
      await reached("first step");
      return handle;
    },
  };
});

/** The file system as it is, for what the tests themselves do */
const { chmod, link, mkdir, mkdtemp, readFile, rename, rm, stat, symlink, writeFile } =
  await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

const posix = process.platform !== "win32";
let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  file = join(dir, "secret.key");
});
afterEach(async () => {
  Object.assign(exchange.state, { planned: undefined, opened: 0, closed: 0 });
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
    // Still empty at the first looks, with a key at a later one: each look opens the file anew
    await put(file, "", "600");
    const waiting = start();
    await sleep(50);
    await writeFile(file, `${KEY_BASE64}\n`);
    note(await waiting);
    await rm(file);
    await mkdir(file);
    note(await start());
    expect(outcomes).toEqual([KEY_ID, KEY_ID, "refused", "refused", KEY_ID, "refused"]);
    const { opened, closed } = exchange.state;
    // Seven looks at the least: one for each start and one more while the file was empty
    expect(opened).toBeGreaterThanOrEqual(7);
    expect({ opened, closed }).toEqual({ opened, closed: opened });
  });
});

describe.skipIf(!posix)("Key file that is no file", () => {
  /** The start, given two seconds: reading a FIFO nobody writes to waits for a writer for ever */
  const startInTime = () => Promise.race([start(), sleep(2000).then(() => "still waiting after two seconds")]);

  it("Angriff: a FIFO in the place of the key file is refused at once, instead of keeping the start waiting for whoever writes a key into it", async () => {
    expect(spawnSync("mkfifo", ["-m", "600", file]).status).toBe(0);
    expect(await startInTime()).toBe("refused: <file>: the key file is not a regular file; nothing was read from it");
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
