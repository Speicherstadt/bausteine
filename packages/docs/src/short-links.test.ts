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

test("/adr/ führt auf adr.html, auch wenn adr/ Unterseiten hat", async () => {
  const site = join(dist, "unterordner");
  mkdirSync(join(site, "adr"), { recursive: true });
  for (const path of ["adr.html", "adr/decision.html"]) writeFileSync(join(site, path), `<html lang="de"></html>`);
  expect(await addShortLinks(site)).toEqual(["adr", "adr/decision"]);
  expect(readFileSync(join(site, "adr/index.html"), "utf-8")).toContain('location.replace("../adr.html" + location.hash)');
});
