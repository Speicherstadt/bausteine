import { describe, expect, it } from "vitest";
import { isWellFormedText } from "./utf8.ts";

/** What the rule stands for: the text comes back from its UTF-8 bytes as it went in */
const keepsItsBytes = (text: string) => Buffer.from(text, "utf8").toString("utf8") === text;

/** The code units at the edges of the surrogates (U+D800 to U+DBFF high, U+DC00 to U+DFFF low) and some far from them */
const UNITS = [0x0000, 0x0041, 0x00e4, 0xd7ff, 0xd800, 0xd801, 0xdbff, 0xdc00, 0xdc01, 0xdfff, 0xe000, 0xfeff, 0xfffd, 0xffff];

describe("Well-formed text", () => {
  it("takes text whose surrogates stand in pairs, and nothing else", () => {
    const paired = ["", "a", "Grüße aus Köln: 🔑 100 €", "🔑🔑", "\uD800\uDC00", "\uDBFF\uDFFF", "a\uFFFD", "\u0000", "\uFEFFx", "\uFFFE\uFFFF"];
    // A high surrogate at the end, before text or before another high one; a low one at the start, alone or twice
    const high = ["\uD800", "a\uD83D", "\uD83Da", "\uD83D\uD83D\uDD11", "\uDBFF\uE000"];
    const low = ["\uDD11", "\uDD11\uD83D", "🔑\uDD11", "\uDC00\uDC00", "\uD7FF\uDC00"];
    expect(paired.filter((text) => !isWellFormedText(text)).map((text) => JSON.stringify(text))).toEqual([]);
    expect([...high, ...low].filter((text) => isWellFormedText(text)).map((text) => JSON.stringify(text))).toEqual([]);
  });

  it("agrees with the way through UTF-8 for every run of up to three code units around the surrogates", () => {
    const texts = UNITS.flatMap((a) => [[a], ...UNITS.flatMap((b) => [[a, b], ...UNITS.map((c) => [a, b, c])])]).map((units) => String.fromCharCode(...units));
    expect(texts).toHaveLength(14 + 14 * 14 + 14 * 14 * 14);
    const differing = texts.filter((text) => isWellFormedText(text) !== keepsItsBytes(text));
    expect(differing.map((text) => JSON.stringify(text))).toEqual([]);
    // Both kinds are among them
    expect(new Set(texts.map(keepsItsBytes)).size).toBe(2);
  });

  it("what is no text is not well-formed text, as untyped code may pass it", () => {
    // In a template every plain object reads "[object Object]", and bytes are read as UTF-8 later
    for (const foreign of [undefined, null, 42, {}, ["a"], new Uint8Array([0x61]), new String("a")]) {
      expect(isWellFormedText(foreign as unknown as string)).toBe(false);
    }
  });
});
