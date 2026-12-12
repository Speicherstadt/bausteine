import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * The browser exports (viewer, highlight layer, gestures, view) run without Node and without the reader: every file
 * they reach by a relative import must avoid Node built-ins, Buffer and the worker. Text and styles go in as text and
 * one property at a time, so a strict Content Security Policy holds.
 */
const IMPORT = /^\s*(?:import|export)\b[^;]*?from\s+"([^"]+)"/gm;

function importChain(file: string, seen = new Set<string>()): { files: string[]; external: string[] } {
  seen.add(file);
  const external: string[] = [];
  for (const [, specifier] of readFileSync(new URL(file, import.meta.url), "utf8").matchAll(IMPORT)) {
    if (!specifier) continue;
    if (!specifier.startsWith("./")) external.push(specifier);
    else if (!seen.has(specifier)) external.push(...importChain(specifier, seen).external);
  }
  return { files: [...seen].sort(), external };
}

const code = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*/g, "");

describe("the browser exports", () => {
  for (const entry of ["./viewer.ts", "./highlight-layer.ts", "./gestures.ts", "./view.ts"]) {
    it(`${entry} reaches no Node built-in and nothing from outside`, () => {
      const { files, external } = importChain(entry);
      expect(external).toEqual([]);
      expect(files).not.toContain("./reader.ts");
      expect(files).not.toContain("./worker.ts");
      for (const file of files) expect(code(file), file).not.toMatch(/\bBuffer\b|\bprocess\./);
    });
  }

  it("Angriff: no file of the viewer sets markup, a style attribute or cssText", () => {
    const { files } = importChain("./viewer.ts");
    expect(files).toContain("./viewer-page.ts");
    for (const file of files)
      expect(code(file), file).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|setAttribute\(\s*"style"|\.cssText|<style/);
  });
});
