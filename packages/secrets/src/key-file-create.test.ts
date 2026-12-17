import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadKeyFile, startsEnded } from "./test-helpers.ts";

/** The mode of each file at the moment it was created, before anything was written into it */
const createdWith: string[] = [];

// writeFile in its two steps, create and write, with a look at the file between them. What loadKeyFile does next does
// not show it: a file created readable for others is closed when the key is read back, one created wide open is
// refused only then.
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...real,
    writeFile: async (file: string, data: string, options: { mode?: number; flag?: string }) => {
      const handle = await real.open(file, options.flag, options.mode);
      try {
        createdWith.push(((await handle.stat()).mode & 0o777).toString(8));
        await handle.writeFile(data);
      } finally {
        await handle.close();
      }
    },
  };
});

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "secrets-"));
});
afterEach(async () => {
  await startsEnded();
  await rm(dir, { recursive: true, force: true });
});

describe("Key file, while it is created", () => {
  it.skipIf(process.platform === "win32")("Angriff: other users reading the key in the moment the file appears", async () => {
    // Without a umask nothing but the mode loadKeyFile asks for keeps the new file closed
    const umask = process.umask(0);
    try {
      await loadKeyFile(join(dir, "secret.key"));
    } finally {
      process.umask(umask);
    }
    expect(createdWith).toEqual(["600"]);
  });
});
