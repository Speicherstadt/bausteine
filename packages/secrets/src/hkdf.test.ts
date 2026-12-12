import { createHmac, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deriveKey } from "./derive.ts";
import { hkdfByHand, testKey } from "./test-helpers.ts";

describe("HKDF", () => {
  it("the hand-written HKDF of the tests gives the test vector of RFC 5869, A.1", () => {
    const ikm = Buffer.alloc(22, 0x0b);
    const salt = Buffer.from("000102030405060708090a0b0c", "hex");
    const info = Buffer.from("f0f1f2f3f4f5f6f7f8f9", "hex");
    const okm = "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865";
    expect(hkdfByHand(ikm, salt, info, 42).toString("hex")).toBe(okm);
    expect(Buffer.from(hkdfSync("sha256", ikm, salt, info, 42)).toString("hex")).toBe(okm);
  });

  it("derives a subkey per purpose, as written out from the RFC", () => {
    const key = testKey();
    const expected = hkdfByHand(key.bytes, new Uint8Array(0), Buffer.from("speicherstadt/secrets/v1/subkey\nobject-names"), 32);
    expect(Buffer.from(deriveKey(key, "object-names")).equals(expected)).toBe(true);
    expect(deriveKey(key, "object-names")).toHaveLength(32);
    expect(deriveKey(key, "object-names", 64)).toHaveLength(64);
    expect(deriveKey(key, "object-names", 16)).toHaveLength(16);
    // The purpose goes into `info` as UTF-8
    const umlauts = hkdfByHand(key.bytes, new Uint8Array(0), Buffer.from("speicherstadt/secrets/v1/subkey\nnamen/Müller €", "utf8"), 32);
    expect(Buffer.from(deriveKey(key, "namen/Müller €")).equals(umlauts)).toBe(true);
  });

  it("a subkey goes to Web Crypto as it is", async () => {
    const subkey = deriveKey(testKey(), "object-names");
    const name = new TextEncoder().encode("ab/abcdef");
    // importKey compiles for Uint8Array<ArrayBuffer> only; with a wider type the app has to copy the subkey or cast
    const hmacKey = await crypto.subtle.importKey("raw", subkey, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = Buffer.from(await crypto.subtle.sign("HMAC", hmacKey, name));
    expect(mac.equals(createHmac("sha256", subkey).update(name).digest())).toBe(true);
    expect(subkey.buffer.byteLength).toBe(32);
  });

  it("Angriff: a subkey says nothing about another purpose or another master key", () => {
    const names = Buffer.from(deriveKey(testKey(), "object-names")).toString("hex");
    expect(Buffer.from(deriveKey(testKey(), "object-name")).toString("hex")).not.toBe(names);
    expect(Buffer.from(deriveKey(testKey(1), "object-names")).toString("hex")).not.toBe(names);
    expect(names).not.toBe(Buffer.from(testKey().bytes).toString("hex"));
  });

  it("Angriff: two purposes that differ only in an unpaired surrogate do not share a subkey", () => {
    // As UTF-8 every unpaired surrogate is written as U+FFFD: "tenant:\uD800" and "tenant:\uD801" would be one info
    expect(() => deriveKey(testKey(), "tenant:\uD800")).toThrow();
    expect(() => deriveKey(testKey(), "tenant:\uDC01")).toThrow();
    expect(() => deriveKey(testKey(), { tenant: 1 } as unknown as string)).toThrow();
    expect(deriveKey(testKey(), "tenant:\uFFFD")).toHaveLength(32);
  });

  it("Angriff: a key object that does not hold 32 bytes, as a missing setting leaves it", () => {
    // HKDF takes input of any length, an empty one too: the subkey would be known to everybody
    for (const bytes of [new Uint8Array(0), new Uint8Array(16).fill(7), new Uint8Array(33).fill(7)]) {
      expect(() => deriveKey({ id: "00000000", bytes }, "object-names")).toThrow();
    }
  });

  it("refuses an empty purpose and lengths that are too short to be a key", () => {
    expect(() => deriveKey(testKey(), "")).toThrow();
    expect(() => deriveKey(testKey(), "x", 8)).toThrow();
    expect(() => deriveKey(testKey(), "x", 15)).toThrow();
    expect(() => deriveKey(testKey(), "x", 65)).toThrow();
    expect(() => deriveKey(testKey(), "x", 32.5)).toThrow();
  });
});
