import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { addRobots } from "./robots.ts";

let dist = "";
beforeAll(() => {
  dist = mkdtempSync(join(tmpdir(), "docs-robots-"));
});
afterAll(() => rmSync(dist, { recursive: true }));

const read = () => readFileSync(join(dist, "robots.txt"), "utf-8");

describe("robots.txt", () => {
  test("nennt die Sitemap samt Unterpfad", async () => {
    await addRobots(dist, "https://example.org/projekt");
    expect(read()).toBe("User-agent: *\nAllow: /\n\nSitemap: https://example.org/projekt/sitemap.xml\n");
  });

  test("überschreibt keine eigene", async () => {
    writeFileSync(join(dist, "robots.txt"), "eigene\n");
    await addRobots(dist, "https://example.org");
    expect(read()).toBe("eigene\n");
  });
});
