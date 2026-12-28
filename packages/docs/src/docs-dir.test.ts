import { expect, test } from "vitest";
import { docsDirOf } from "./docs-dir.ts";

test("Vorgabe docs, sonst der genannte Ordner", () => {
  expect(docsDirOf()).toBe("docs");
  expect(docsDirOf("handbuch")).toBe("handbuch");
});

test.each(["", "..", "../x", "a/../..", "/etc", "a b", "a*", 'a"b'])("Angriff: %j ist kein Ordner neben website/", (dir) => {
  expect(() => docsDirOf(dir)).toThrow("docsDir");
});
