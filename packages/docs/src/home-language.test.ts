import { describe, expect, test } from "vitest";
import { homeScript, preferredLanguage } from "./home-language.ts";

const offered = ["en", "de", "pt"];
const prefer = (preferred: string[], stored: string | null = null) => preferredLanguage(offered, preferred, stored);

test("die erste angebotene Sprache des Browsers gewinnt, die Region ist egal", () => {
  expect(prefer(["de-AT", "en"])).toBe("de");
  expect(prefer(["pt-BR"])).toBe("pt");
  expect(prefer(["fr-FR", "DE-de"])).toBe("de");
  expect(prefer(["en", "de"])).toBe("en");
  expect(prefer(["fr"])).toBeUndefined();
  expect(prefer([])).toBeUndefined();
});

test("eine gespeicherte Wahl gilt vor dem Browser", () => {
  expect(prefer(["de"], "en")).toBe("en");
  expect(prefer(["en"], "de")).toBe("de");
});

test.each(["fr", "//evil.example", "javascript:alert(1)", "__proto__", "constructor", ""])("Angriff: der gespeicherte Wert %j wird ignoriert", (stored) => {
  expect(prefer(["de"], stored)).toBe("de");
});

describe("das Skript im head", () => {
  const script = homeScript({ key: "docs-language:/s", homes: { en: "/s/", de: "/s/de/" } });

  const run = ({ languages = ["de-DE"], stored = null as string | null, locked = false, search = "", hash = "" }) => {
    const went: string[] = [];
    const storage = {
      getItem: (key: string) => {
        if (locked) throw new Error("gesperrt");
        return key === "docs-language:/s" ? stored : null;
      },
    };
    const location = { search, hash, replace: (to: string) => went.push(to) };
    new Function("navigator", "localStorage", "location", script)({ languages }, storage, location);
    return went;
  };

  test("leitet auf die Startseite der Sprache, mit Query und Anker", () => {
    expect(run({ search: "?a=1", hash: "#x" })).toEqual(["/s/de/?a=1#x"]);
  });

  test("bleibt in der ersten Sprache", () => {
    expect(run({ languages: ["en-US", "de"] })).toEqual([]);
    expect(run({ languages: ["fr-FR"] })).toEqual([]);
    expect(run({ stored: "en" })).toEqual([]);
  });

  test("ein gesperrter Speicher bricht nichts", () => {
    expect(run({ locked: true })).toEqual(["/s/de/"]);
  });

  test("Angriff: ein fremder Wert im Speicher führt nirgendwo anders hin", () => {
    expect(run({ languages: ["en"], stored: "https://evil.example/" })).toEqual([]);
  });

  test("Angriff: Schlüssel und Adressen beenden das <script> nicht", () => {
    expect(homeScript({ key: "</script>", homes: { en: "/", de: "</script>" } })).not.toContain("</script>");
  });
});
