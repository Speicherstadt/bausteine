import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * @speicherstadt/einvoice/read also runs in browsers (Schreibzeug parses XML there): read.ts and every relative import
 * it reaches must avoid Node built-ins and Buffer. The only external dependency is fast-xml-parser, which runs in browsers.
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
  return { files: [...seen], external };
}

describe("read.ts without Node built-ins", () => {
  const { files, external } = importChain("./read.ts");

  it("follows imports down to the CII and UBL readers", () => {
    expect(files).toEqual(expect.arrayContaining(["./read.ts", "./read-tree.ts", "./read-cii.ts", "./read-ubl.ts", "./read-types.ts"]));
    expect(files).not.toContain("./pdf-attachment.ts");
  });

  it("imports only fast-xml-parser externally and uses no Buffer", () => {
    expect([...new Set(external)]).toEqual(["fast-xml-parser"]);
    for (const file of files) expect(readFileSync(new URL(file, import.meta.url), "utf8"), file).not.toMatch(/\bBuffer\b|\bprocess\./);
  });
});
