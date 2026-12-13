import { describe, expect, it } from "vitest";
import { purposeOf } from "./purpose.ts";
import { testKey } from "./test-helpers.ts";
import { decryptText, encryptText } from "./text.ts";
import { isWellFormedText } from "./utf8.ts";

const key = testKey();

describe("Purpose from parts", () => {
  it("writes the parts as a JSON array: stored values depend on this spelling", () => {
    expect(purposeOf("accounts", "token", 42)).toBe('["accounts","token",42]');
    expect(purposeOf("vapid")).toBe('["vapid"]');
    // Beyond ASCII as it is; quotes, backslashes and control characters as JSON escapes them
    expect(purposeOf("Müller & Söhne €", 'a"b\\c', "line\nbreak\u0001", "🔑")).toBe('["Müller & Söhne €","a\\"b\\\\c","line\\nbreak\\u0001","🔑"]');
  });

  it("Angriff: two places whose parts run together into one purpose", () => {
    // Joined with ":" both are "a:b:c", and a value of one place opens at the other
    expect(purposeOf("a:b", "c")).not.toBe(purposeOf("a", "b:c"));
    const value = encryptText(key, purposeOf("a:b", "c"), "x");
    expect(decryptText([key], purposeOf("a", "b:c"), value)).toEqual({ ok: false, reason: "invalid" });
    // Separators, quotes, brackets and line breaks inside a part, and the same text split in other places
    const places = [
      ["a:b", "c"],
      ["a", "b:c"],
      ["a", "b", "c"],
      ["a:b:c"],
      ["a", "b"],
      ['a","b'],
      ["a,b"],
      ['["a","b"]'],
      ["a\nb"],
      ["a", "\nb"],
      ["a\n", "b"],
      ["a\\", "b"],
      ["a", "\\b"],
      [12],
      [1, 2],
      ["1,2"],
      ["12"],
    ];
    expect(new Set(places.map((parts) => purposeOf(...parts))).size).toBe(places.length);
    // The parts can be read back from the purpose, so two lists of parts never share one
    for (const parts of places) expect(JSON.parse(purposeOf(...parts))).toEqual(parts);
  });

  it("a number and the text of its digits are two places, as they are two values in JSON", () => {
    expect(purposeOf("accounts", 1)).not.toBe(purposeOf("accounts", "1"));
    // The same number has one spelling
    expect(purposeOf(-0)).toBe(purposeOf(0));
    expect(purposeOf(Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER)).toBe("[9007199254740991,-9007199254740991]");
  });

  it("the purpose is text the cipher takes, also from a part cut inside a surrogate pair", () => {
    const high = "🔑".slice(0, 1);
    const low = "🔑".slice(1);
    for (const parts of [[high], [low], ["a", `${high}b`], [low, high]]) {
      const purpose = purposeOf(...parts);
      expect(isWellFormedText(purpose)).toBe(true);
      expect(decryptText([key], purpose, encryptText(key, purpose, "x"))).toEqual({ ok: true, value: "x" });
      expect(JSON.parse(purpose)).toEqual(parts);
    }
    // A place of its own: not the one of U+FFFD, which the surrogate is as UTF-8, and not the one of the escape as text
    expect(new Set([purposeOf(high), purposeOf(low), purposeOf("�"), purposeOf("\\ud83d")]).size).toBe(4);
  });

  it("Angriff: a missing or foreign part does not become a purpose that many rows share", () => {
    const untyped = purposeOf as (...parts: unknown[]) => string;
    // JSON writes null for undefined, NaN and Infinity, {} for every plain object, and an empty text binds no row
    const foreign = [undefined, null, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, {}, { id: 1 }, [], ["a"], true, ""];
    // What JSON writes like a text or number, would lose on the way or cannot write at all
    const disguised = [new String("a"), new Number(1), new Date(0), { toJSON: () => "a" }, 1n, Symbol("a"), () => "a"];
    // A number that is no id: beyond 2^53 two ids are one number, and a fraction is written differently elsewhere
    const numbers = [2 ** 53, -(2 ** 53), 0.5, 1e21];
    for (const part of [...foreign, ...disguised, ...numbers]) {
      expect(() => untyped("accounts", "token", part)).toThrow("purposeOf needs");
      expect(() => untyped(part)).toThrow("purposeOf needs");
    }
    // The parts as one array instead of one by one
    expect(() => untyped(["accounts", "token", 42])).toThrow("purposeOf needs");
  });

  it("the refusal names the part that is none, counted from 1", () => {
    expect(() => purposeOf("")).toThrow("part 1 is neither");
    expect(() => purposeOf("accounts", "", 42)).toThrow("part 2 is neither");
    expect(() => purposeOf("accounts", "token", 0.5)).toThrow("part 3 is neither");
  });

  it("refuses to make a purpose out of nothing", () => {
    expect(() => purposeOf()).toThrow("purposeOf needs at least one part");
  });
});
