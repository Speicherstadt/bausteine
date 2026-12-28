import { describe, expect, test } from "vitest";
import { slugify, slugifyUnicode, unique } from "./slug.ts";

// Erwartete Werte aus Python-Markdown 3.11 (toc) und pymdownx 14.1 (slugs.slugify(case=lower))
const HEADINGS = [
  "Für Büro, weißt du",
  "Beispiel – mail & chat",
  "§ 13b UStG: Ärger/Öl",
  "Zwei  Leerzeichen",
  "ERiC_WORKER x²",
  "Cafe\u0301 au lait",
  "Straße ẞ İ",
  "Über uns 🚀 jetzt",
  "a - b",
  "<details> nutzen",
];

test("unicode: wie pymdownx.slugs.slugify mit case=lower", () => {
  expect(HEADINGS.map(slugifyUnicode)).toEqual([
    "für-büro-weißt-du",
    "beispiel--mail--chat",
    "-13b-ustg-ärgeröl",
    "zwei-leerzeichen",
    "eric_worker-x²",
    "café-au-lait",
    "straße-ß-i",
    "über-uns--jetzt",
    "a---b",
    "nutzen",
  ]);
});

test("ascii: wie Python-Markdown", () => {
  expect(HEADINGS.map(slugify)).toEqual([
    "fur-buro-weit-du",
    "beispiel-mail-chat",
    "13b-ustg-argerol",
    "zwei-leerzeichen",
    "eric_worker-x2",
    "cafe-au-lait",
    "strae-i",
    "uber-uns-jetzt",
    "a-b",
    "details-nutzen",
  ]);
});

describe("Doppelte, wie toc.unique", () => {
  test("zählt die Nummer am Ende hoch und füllt leere Anker", () => {
    const taken = new Set<string>();
    const add = (slug: string) => {
      const id = unique(slug, taken);
      taken.add(id);
      return id;
    };
    expect(["a", "a", "a_1", "a_1", ""].map(add)).toEqual(["a", "a_1", "a_2", "a_3", "_1"]);
  });
});
