import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { check } from "./check.ts";

const packageDir = join(import.meta.dirname, "..");
const website = join(packageDir, "example/website");
const page = (name: string) => readFileSync(join(website, "dist", name), "utf-8");

describe("example/ wird gebaut", () => {
  beforeAll(() => {
    execFileSync(process.execPath, ["--bun", join(packageDir, "node_modules/.bin/astro"), "build", "--force"], {
      cwd: website,
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: "1", NODE_ENV: "production" },
      stdio: ["ignore", "ignore", "inherit"],
    });
  }, 60_000);

  test("die Prüfung findet nichts", async () => {
    const rules = { site: "https://example.org", languages: ["de"], everywhere: ["Impressum"] };
    expect(await check(join(website, "dist"), rules)).toEqual([]);
  });

  test("mit einer Sprache gibt es weder Auswahl noch hreflang", () => {
    expect(page("index.html")).toContain('<html lang="de"');
    expect(page("index.html")).not.toMatch(/hreflang=|class="[^"]*dt-language/);
  });

  test("Bilder kommen als WebP, die Tabelle als Karten", () => {
    expect(page("index.html")).toMatch(/<img[^>]*srcset="[^"]*\.webp/);
    expect(page("index.html")).toContain('class="dt-cards"');
  });

  test("Kästen, Aufklappen und Diagramme aus dem Markdown", () => {
    const html = page("anleitung.html");
    expect(html).toContain("starlight-aside--caution");
    expect(html).toContain("<summary>Wie geht das?</summary>");
    expect(html).toContain('<pre class="mermaid not-content">');
  });
});
