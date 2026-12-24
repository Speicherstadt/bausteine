import { describe, expect, it } from "vitest";
import packageJson from "../package.json" with { type: "json" };

/**
 * What the package name gives; a name that goes missing breaks every app that uses it. The README imports each of them
 * from its part (`@speicherstadt/secrets/key`, …), which the second test holds against this list.
 */
const ROOT = [
  "BYTES_OVERHEAD",
  "KEY_LENGTH",
  "createCheckValue",
  "decryptBytes",
  "decryptText",
  "deriveKey",
  "encryptBytes",
  "encryptText",
  "keyFromBytes",
  "keyId",
  "keyIdOfBytes",
  "keyIdOfText",
  "loadKeyFile",
  "parseKey",
  "purposeOf",
  "verifyCheckValue",
];

describe("the public surface", () => {
  it("the package name gives these functions and constants, no more and no fewer", async () => {
    expect(Object.keys(await import("@speicherstadt/secrets")).sort()).toEqual(ROOT);
  });

  it("each part can be imported on its own, and gives what the package name gives from it", async () => {
    const root: Record<string, unknown> = await import("@speicherstadt/secrets");
    const parts = Object.keys(packageJson.exports).filter((path) => path !== ".");
    expect(parts).toEqual(["./key", "./text", "./bytes", "./derive", "./check-value", "./purpose", "./key-file"]);
    const modules: Record<string, unknown>[] = await Promise.all(parts.map((part) => import(/* @vite-ignore */ `@speicherstadt/secrets/${part.slice(2)}`)));
    for (const [name, value] of Object.entries(root)) {
      const givers = modules.filter((module) => module[name] === value);
      expect(givers, name).toHaveLength(1);
    }
  });
});
