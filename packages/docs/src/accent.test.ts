import { describe, expect, test } from "vitest";
import { accentStyle } from "./accent.ts";

const green = { light: "#1f6f5c", dark: "#3fa284" };

describe("Akzentfarbe", () => {
  test("ohne `button` bleibt der Hauptknopf schwarz oder weiß", () => {
    expect(accentStyle(green)).toBe(':root{--dt-accent:#3fa284}:root[data-theme="light"]{--dt-accent:#1f6f5c}');
  });

  test("mit `button` trägt er die Akzentfarbe", () => {
    expect(accentStyle({ ...green, button: true })).toContain("--dt-button:var(--dt-accent)");
  });

  test.each([
    [{ light: "#6fcfb0", dark: "#3fa284" }, "light"],
    [{ light: "#1f6f5c", dark: "#14463a" }, "dark"],
    [{ light: "#1f6f5c", dark: "teal" }, "dark"],
  ])("mit `button` muss die Schrift darauf lesbar sein: %o", (accent, at) => {
    expect(() => accentStyle({ ...accent, button: true })).toThrow(`accent.${at}`);
  });
});
