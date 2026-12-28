import { expect, test } from "vitest";
import { ATTRIBUTES, parseAttributes } from "./attributes.ts";

const leading = new RegExp(`^${ATTRIBUTES}`);

test("liest Werte mit und ohne Anführungszeichen", () => {
  const list = leading.exec(`{ .a.b #c width=260 alt="x y" href=a?b=c }`)?.[1] ?? "";
  expect(parseAttributes(list)).toEqual({ className: ["a", "b"], id: "c", width: "260", alt: "x y", href: "a?b=c" });
});

// Ohne Grenze wächst die Laufzeit mit jedem „a=“ um gut die Hälfte: Eine Zeile hielte den Build an
test("Angriff: eine offene Liste aus lauter a= hält den Build nicht auf", () => {
  const start = performance.now();
  for (let line = 0; line < 5; line++) expect(leading.test(`{a=${"a=".repeat(60)} `)).toBe(false);
  expect(performance.now() - start).toBeLessThan(1000);
}, 60_000);
