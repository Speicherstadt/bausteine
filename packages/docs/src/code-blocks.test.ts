import { describe, expect, test } from "vitest";
import { codeBlocks } from "./code-blocks.ts";

describe("Codeblöcke", () => {
  test("Caddyfiles bekommen die Farben von nginx", () => {
    expect(codeBlocks(undefined)).toEqual({ shiki: { langAlias: { caddy: "nginx", caddyfile: "nginx" } } });
  });

  test("die Angaben eines Projekts bleiben und gehen vor", () => {
    expect(codeBlocks({ themes: ["nord"], shiki: { langAlias: { caddy: "ini", conf: "ini" } } })).toEqual({
      themes: ["nord"],
      shiki: { langAlias: { caddy: "ini", caddyfile: "nginx", conf: "ini" } },
    });
  });

  test("abgeschaltet bleibt abgeschaltet", () => {
    expect(codeBlocks(false)).toBe(false);
  });
});
