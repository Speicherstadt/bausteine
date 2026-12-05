import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/*
 * @speicherstadt/erechnung/lesen läuft auch im Browser (Schreibzeug liest dort XML): lesen.ts und alles, was es relativ
 * importiert, kommt ohne Node-Module und ohne Buffer aus. Von außen nur fast-xml-parser, das selbst ohne Node läuft.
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

describe("lesen.ts ohne Node", () => {
  const { files, external } = importChain("./lesen.ts");

  it("folgt den Importen bis zu den Lesern von CII und UBL", () => {
    expect(files).toEqual(expect.arrayContaining(["./lesen.ts", "./lesen-baum.ts", "./lesen-cii.ts", "./lesen-ubl.ts", "./lesen-typen.ts"]));
    expect(files).not.toContain("./pdf-anhang.ts");
  });

  it("importiert von außen nur fast-xml-parser und nutzt kein Buffer", () => {
    expect([...new Set(external)]).toEqual(["fast-xml-parser"]);
    for (const file of files) expect(readFileSync(new URL(file, import.meta.url), "utf8"), file).not.toMatch(/\bBuffer\b|\bprocess\./);
  });
});
