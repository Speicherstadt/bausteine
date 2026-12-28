import { describe, expect, test } from "vitest";
import { renderer } from "./render.testing.ts";

const symbols = { "material-bug": '<svg viewBox="0 0 24 24"><path d="M1 1"/></svg>' };
const html = await renderer({ symbols });

describe("Symbole :material-…:", () => {
  test("werden SVG, mit Klassen aus { … }", async () => {
    expect(await html(":material-bug:{ .lg .middle } **Fehler**")).toBe(
      '<p><span class="dt-icon lg middle" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M1 1"></path></svg></span> <strong>Fehler</strong></p>',
    );
  });

  test("Uhrzeiten und Code bleiben", async () => {
    expect(await html("10:30:00 und :x:")).toBe("<p>10:30:00 und :x:</p>");
    expect(await html("`:material-bug:`")).toBe("<p><code>:material-bug:</code></p>");
    expect(await html("```\n:material-nix:\n```")).toContain(":material-nix:");
  });

  test("ein nicht zugeordnetes Symbol bricht den Build ab", async () => {
    await expect(html("a :octicons-heart-24: b")).rejects.toThrow("octicons-heart-24: kein Symbol");
    await expect(html(":material-nix:")).rejects.toThrow("material-nix");
  });

  test("Angriff: Attribute an Symbolen brechen nicht aus", async () => {
    const out = await html(`:material-bug:{ title='" onmouseover="alert(1)' }`);
    expect(out).toContain('title="&#x22; onmouseover=&#x22;alert(1)"');
  });
});
