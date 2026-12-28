import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { assertPatterns, copyFiles, findFile } from "./files.ts";

const root = mkdtempSync(join(tmpdir(), "docs-files-"));
const docs = join(root, "docs");
const patterns = ["*.png", "assets/**", "screenshots/**"];
const write = (path: string, text = path) => {
  mkdirSync(join(root, path, ".."), { recursive: true });
  writeFileSync(join(root, path), text);
};

beforeAll(() => {
  for (const path of ["docs/hero.png", "docs/assets/js/a.js", "docs/screenshots/de/b.png", "docs/geheim.md", "docs/assets/.env", "secret.png"]) write(path);
  symlinkSync(join(root, "secret.png"), join(docs, "nach-aussen.png"));
});
afterAll(() => rmSync(root, { recursive: true }));

const find = (path: string) => findFile(docs, path, patterns);

test("liefert, was auf ein Muster passt", async () => {
  expect(await find("hero.png")).toBeDefined();
  expect(await find("assets/js/a.js")).toBeDefined();
  expect(await find("screenshots/de/b.png")).toBeDefined();
});

test("sonst nichts aus docs/", async () => {
  expect(await find("geheim.md")).toBeUndefined();
  expect(await find("assets")).toBeUndefined();
  expect(await find("assets/fehlt.js")).toBeUndefined();
});

test.each([
  "../secret.png",
  "assets/../../secret.png",
  "assets/%2e%2e/%2e%2e/secret.png",
  "assets/..%2f..%2fsecret.png",
  "assets\\..\\..\\secret.png",
  "/etc/passwd",
  "assets/.env",
  "assets/%00",
  "%E0%A4%A",
])("Angriff: %s liefert nichts", async (path) => {
  expect(await find(path)).toBeUndefined();
});

test("Angriff: ein Verweis in docs/, der hinausführt, liefert nichts", async () => {
  expect(await find("nach-aussen.png")).toBeUndefined();
});

test("Angriff: ein Verweis in docs/ auf eine versteckte Datei liefert sie nicht", async () => {
  write("docs/.env.local");
  write("docs/.intern/notiz.txt");
  symlinkSync(join(docs, ".env.local"), join(docs, "assets/konfig.txt"));
  symlinkSync(join(docs, ".intern/notiz.txt"), join(docs, "assets/notiz.txt"));
  expect(await find("assets/konfig.txt")).toBeUndefined();
  expect(await find("assets/notiz.txt")).toBeUndefined();
});

describe("Muster", () => {
  test.each(["../*.png", "assets/../../**", "/etc/**", "", "a\\b"])("Angriff: %j wird abgelehnt", (pattern) => {
    expect(() => assertPatterns([pattern], "files")).toThrow("files");
  });
});

test("kopiert nur das Passende und überschreibt nichts Gebautes", async () => {
  const dist = join(root, "dist");
  write("dist/hero.png", "gebaut");
  await copyFiles(docs, dist, patterns);
  expect(readFileSync(join(dist, "hero.png"), "utf-8")).toBe("gebaut");
  expect(existsSync(join(dist, "assets/js/a.js"))).toBe(true);
  expect(existsSync(join(dist, "screenshots/de/b.png"))).toBe(true);
  for (const path of ["geheim.md", "nach-aussen.png", "assets/.env"]) expect(existsSync(join(dist, path))).toBe(false);
});
