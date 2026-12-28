import { expect, test } from "vitest";
import { pageId } from "./content.ts";

test("die Seite heißt wie ihre Datei, auch mit Punkten und Großbuchstaben", () => {
  const id = (entry: string) => pageId({ entry, data: {} });
  expect(["README.md", "stand-1.2.md", "de/index.md", "adr/Über_uns.md"].map(id)).toEqual(["README", "stand-1.2", "de", "adr/Über_uns"]);
  expect(pageId({ entry: "a.md", data: { slug: "anders" } })).toBe("anders");
});
