import { describe, expect, test } from "vitest";
import { movedProblems } from "./check-moved.ts";
import { parsePage } from "./check-page.ts";

const site = "https://example.org/p";

const page = (path: string, body: string, moved?: Record<string, string>) => {
  // So kodiert Astro das Attribut
  const script = moved ? `<script data-moved="${JSON.stringify(moved).replaceAll('"', "&quot;")}"></script>` : "";
  return [path, parsePage(path, `<head>${script}</head><body>${body}</body>`, site)] as const;
};

const problems = (moved: Record<string, string>, old = "") =>
  movedProblems(new Map([page("alt.html", old, moved), page("neu.html", '<h2 id="übung">Übung</h2>')]), { site });

describe("check: umgezogene Abschnitte", () => {
  test("Ziel da, alter Anker weg", () => {
    expect(problems({ übung: "/p/neu.html#übung" })).toEqual([]);
  });

  test("meldet fehlende Ziel-Seite und fehlenden Ziel-Anker", () => {
    expect(problems({ a: "/p/neu.html#a", übung: "/p/fort.html#übung" })).toEqual([
      "alt.html: #a führt auf /p/neu.html#a, das es nicht gibt",
      "alt.html: #übung führt auf /p/fort.html#übung, das es nicht gibt",
    ]);
  });

  test("meldet einen alten Anker, den es noch gibt", () => {
    expect(problems({ übung: "/p/neu.html#übung" }, '<h2 id="übung">Alt</h2>')).toEqual(["alt.html: #übung gilt als umgezogen, steht aber noch auf der Seite"]);
  });
});
