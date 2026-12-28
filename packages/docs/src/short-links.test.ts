import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { addShortLinks, shortLinkPage } from "./short-links.ts";

const dist = mkdtempSync(join(tmpdir(), "docs-short-"));
afterAll(() => rmSync(dist, { recursive: true }));

test("/api/ führt auf api.html, Start, 404 und vorhandene Ordner bleiben", async () => {
  for (const path of ["index.html", "404.html", "api.html", "assets.html", "de/api.html", "de/index.html"]) {
    mkdirSync(join(dist, path, ".."), { recursive: true });
    writeFileSync(join(dist, path), `<html lang="de"></html>`);
  }
  mkdirSync(join(dist, "assets"));
  expect(await addShortLinks(dist)).toEqual(["api", "de/api"]);
  expect(readFileSync(join(dist, "api/index.html"), "utf-8")).toContain('location.replace("../api.html" + location.hash)');
  expect(readFileSync(join(dist, "de/api/index.html"), "utf-8")).toContain("url=../api.html");
  for (const path of ["index", "404", "de/index", "assets"]) expect(existsSync(join(dist, path, "index.html"))).toBe(false);
});

test("die Weiterleitung steht nicht im Index", () => {
  expect(shortLinkPage("../api.html", "de")).toContain('<meta name="robots" content="noindex">');
});

test("Angriff: ein Dateiname bricht nicht aus", () => {
  const page = shortLinkPage('../"></a></script><script>alert(1)</script>.html', "de");
  expect(page).not.toContain("<script>alert(1)");
});
