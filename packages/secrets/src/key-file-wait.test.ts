import { setTimeout as sleep } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KEY_BASE64, loadKeyFile, startsEnded } from "./test-helpers.ts";

/*
 * A key file that holds no key yet: creating it and writing the key into it are two steps, so a start that meets the
 * file between them waits for the key, for a second by the clock. The package's calls for the open file are followed
 * here: what the other start does happens once this start has read a file without a key, not after some time, and
 * each call can be made to take longer, as on a machine under load.
 */

// Hoisted with the mock below, which is set up before anything else in this file runs
const followed = vi.hoisted(() => {
  /** `onEmpty` runs once, when the start has read a file that holds nothing but blanks; `slowerBy` is added to every call for the file, in milliseconds; `pauses` are the times the package asked to wait for, in milliseconds */
  const state: { onEmpty?: () => Promise<void>; slowerBy: number; emptyLooks: number; pauses: number[] } = { slowerBy: 0, emptyLooks: 0, pauses: [] };
  return { state };
});

vi.mock("node:timers/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:timers/promises")>();
  const setTimeout = ((...args: Parameters<typeof real.setTimeout>) => {
    followed.state.pauses.push(Number(args[0]));
    return real.setTimeout(...args);
  }) as typeof real.setTimeout;
  return { ...real, setTimeout };
});

vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  const { state } = followed;
  const slowed =
    <A extends unknown[], R>(call: (...args: A) => Promise<R>) =>
    async (...args: A): Promise<R> => {
      if (state.slowerBy > 0) await sleep(state.slowerBy);
      return call(...args);
    };
  return {
    ...real,
    open: slowed(async (...args: Parameters<typeof real.open>) => {
      const handle = await real.open(...args);
      const read = handle.read.bind(handle);
      const given: Uint8Array[] = [];
      handle.read = slowed(async (buffer: Uint8Array, offset: number, length: number) => {
        const result = await read(buffer, offset, length);
        given.push(buffer.slice(offset, offset + result.bytesRead));
        // The end of the file: what it gave holds no key
        if (result.bytesRead === 0 && Buffer.concat(given).toString("utf8").trim() === "") {
          state.emptyLooks += 1;
          const { onEmpty } = state;
          state.onEmpty = undefined;
          await onEmpty?.();
        }
        return result;
      }) as typeof handle.read;
      handle.stat = slowed(handle.stat.bind(handle)) as typeof handle.stat;
      handle.close = slowed(handle.close.bind(handle));
      return handle;
    }),
  };
});

/** The file system as it is, for what the tests themselves do */
const { mkdtemp, open, rm, writeFile } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
const { tmpdir } = await import("node:os");
const { join } = await import("node:path");

let dir: string;
let file: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
  file = join(dir, "secret.key");
});
afterEach(async () => {
  await startsEnded();
  Object.assign(followed.state, { onEmpty: undefined, slowerBy: 0, emptyLooks: 0, pauses: [] });
  await rm(dir, { recursive: true, force: true });
});

/** One start of the app: the ids of its keys, or why the start was refused */
const start = (): Promise<string> =>
  loadKeyFile(file).then(
    (keys) => keys.map((key) => key.id).join(),
    (error: Error) => `refused: ${error.message.replace(file, "<file>")}`,
  );

describe("Key file that holds no key yet", () => {
  it("a start that meets the file before the other start has written the key into it waits for the key", async () => {
    // Creating the file and writing into it are two steps: this is the other start between them
    const other = await open(file, "wx", 0o600);
    followed.state.onEmpty = async () => {
      await other.writeFile(`${KEY_BASE64}\n`);
      await other.close();
    };
    expect({ result: await start(), emptyLooks: followed.state.emptyLooks }).toEqual({ result: "630dcd29", emptyLooks: 1 });
  });

  it("a file of blank lines gets the same moment as an empty one, for the start that is writing the key", async () => {
    await writeFile(file, "\n\n", { mode: 0o600 });
    followed.state.onEmpty = () => writeFile(file, `${KEY_BASE64}\n`);
    expect({ result: await start(), emptyLooks: followed.state.emptyLooks }).toEqual({ result: "630dcd29", emptyLooks: 1 });
  });

  // Without a pause the second would be filled with looks; with a long one, the start would see the key late
  it("a start that waits for the key pauses between two looks at the file, and for a moment only", async () => {
    await writeFile(file, "", { mode: 0o600 });
    followed.state.onEmpty = () => writeFile(file, `${KEY_BASE64}\n`);
    const result = await start();
    const { emptyLooks, pauses } = followed.state;
    expect({ result, emptyLooks, pauses: pauses.length, shortPause: pauses.every((ms) => ms > 0 && ms <= 50) }).toEqual({
      result: "630dcd29",
      emptyLooks: 1,
      pauses: 1,
      shortPause: true,
    });
  });

  it("a start with a key file that stays empty pauses before every further look", async () => {
    await writeFile(file, "", { mode: 0o600 });
    const result = await start();
    const { emptyLooks, pauses } = followed.state;
    expect(result).toBe("refused: <file>: not a key (expected 32 bytes as base64 or base64url); the file is left untouched");
    expect({ looksAgain: emptyLooks > 1, pausesBetween: pauses.length === emptyLooks - 1, shortPauses: pauses.every((ms) => ms > 0 && ms <= 50) }).toEqual({
      looksAgain: true,
      pausesBetween: true,
      shortPauses: true,
    });
  });

  // Counted in looks, the second would grow with every call a look makes and with the time each of them takes: with
  // 8 ms more for each of the five calls of a look, a hundred looks take over five seconds
  it("a start with a key file that stays empty is refused after a second by the clock, however long each look at the file takes", {
    timeout: 30_000,
  }, async () => {
    await writeFile(file, "", { mode: 0o600 });
    followed.state.slowerBy = 8;
    const before = performance.now();
    const result = await start();
    const took = performance.now() - before;
    expect(result).toBe("refused: <file>: not a key (expected 32 bytes as base64 or base64url); the file is left untouched");
    expect({ aSecondAtLeast: took >= 1000, underTwoSeconds: took < 2000, looksAgain: followed.state.emptyLooks > 2 }).toEqual({
      aSecondAtLeast: true,
      underTwoSeconds: true,
      looksAgain: true,
    });
  });
});
