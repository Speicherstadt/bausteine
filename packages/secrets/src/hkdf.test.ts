import { createHmac, hkdfSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { deriveKey } from "./derive.ts";
import { keyFromBytes } from "./key.ts";
import { hkdfByHand, poolHolds, sharedPool, testKey } from "./test-helpers.ts";

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");

/** `info` as the README gives it: the label, the length of the subkey as 2 bytes big-endian, the purpose as UTF-8 */
const info = (purpose: string, length: number) =>
  Buffer.concat([Buffer.from("speicherstadt/secrets/v1/subkey\n", "utf8"), Buffer.from([length >> 8, length & 0xff]), Buffer.from(purpose, "utf8")]);

describe("HKDF", () => {
  it("the hand-written HKDF of the tests gives the test vector of RFC 5869, A.1", () => {
    const ikm = Buffer.alloc(22, 0x0b);
    const salt = Buffer.from("000102030405060708090a0b0c", "hex");
    const info = Buffer.from("f0f1f2f3f4f5f6f7f8f9", "hex");
    const okm = "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865";
    expect(hkdfByHand(ikm, salt, info, 42).toString("hex")).toBe(okm);
    expect(Buffer.from(hkdfSync("sha256", ikm, salt, info, 42)).toString("hex")).toBe(okm);
  });

  it("a purpose of 990 bytes as UTF-8 still fits, one byte more does not: Node's HKDF takes 1024 bytes of info and the label and the length take 34", () => {
    const key = testKey();
    // 330 characters of 3 bytes each: the bytes count, not the characters
    for (const purpose of ["a".repeat(990), "€".repeat(330)]) {
      expect(hex(deriveKey(key, purpose))).toBe(hkdfByHand(key.bytes, new Uint8Array(0), info(purpose, 32), 32).toString("hex"));
    }
    expect(() => deriveKey(key, "a".repeat(991))).toThrow(RangeError);
    expect(() => deriveKey(key, `${"€".repeat(330)}a`)).toThrow(RangeError);
  });

  it("derives a subkey per purpose and length, as written out from the RFC", () => {
    const key = testKey();
    // The purpose goes into `info` as UTF-8
    for (const purpose of ["object-names", "namen/Müller €"]) {
      for (const length of [16, 32, 64]) {
        const expected = hkdfByHand(key.bytes, new Uint8Array(0), info(purpose, length), length);
        expect(hex(deriveKey(key, purpose, length))).toBe(expected.toString("hex"));
        expect(deriveKey(key, purpose, length)).toHaveLength(length);
      }
    }
    // Without a length the subkey has 32 bytes
    expect(hex(deriveKey(key, "object-names"))).toBe(hex(deriveKey(key, "object-names", 32)));
  });

  it("gives the subkeys worked out outside this package, with HMAC alone", () => {
    // Python's hmac, the 32 bytes also with `openssl dgst -mac HMAC`: PRK = HMAC(32 zero bytes, key), then
    // HMAC(PRK, info ‖ 0x01), for 64 bytes followed by HMAC(PRK, the first block ‖ info ‖ 0x02). The info for 32 bytes:
    // 737065696368657273746164742f736563726574732f76312f7375626b65790a 0020 6f626a6563742d6e616d6573
    const key = testKey();
    expect(hex(deriveKey(key, "object-names", 16))).toBe("0b72a0aacbcd1778ef54f2e6abdbbc7a");
    expect(hex(deriveKey(key, "object-names"))).toBe("e503b46842f07a4386ea262cba7bbbf6a877d6290b8472a44e72b914b77932f7");
    expect(hex(deriveKey(key, "object-names", 64))).toBe(
      "2324db4033211da860fd9e5ff256377087be990e513171d0d4f7d209f5e7d226a2238bd798987b99f4258a296e93aea5dfaa2050e0669743a716f1f05b2bd7ae",
    );
  });

  it("Angriff: a shorter subkey is not the start of a longer one for the same purpose", () => {
    // HKDF-Expand cuts one stream to the length asked for (RFC 5869, 2.3): without the length in `info`, whoever holds
    // the 16 bytes of an AES-128 key would hold the first half of the 32 bytes another part of the app signs with
    const key = testKey();
    for (const [shorter, longer] of [
      [16, 32],
      [16, 64],
      [32, 64],
    ] as const) {
      const start = deriveKey(key, "object-names", longer).subarray(0, shorter);
      expect(hex(start)).not.toBe(hex(deriveKey(key, "object-names", shorter)));
    }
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

  it("Angriff: an app that hands out the memory behind one of its small Buffers does not hand out a subkey", () => {
    // Under Node that memory is the pool all small Buffers share (test-helpers.ts). Under Bun this shows nothing.
    // A master key of its own: the other tests here spell the subkeys of testKey() in hex, through a Buffer of the pool
    const master = keyFromBytes(randomBytes(32));
    if (!master.ok) throw new Error("key");
    const before = sharedPool();
    const subkeys = [16, 32, 64].map((length) => deriveKey(master.key, "object-names", length));
    expect(subkeys.map((subkey) => poolHolds([before, sharedPool()], subkey))).toEqual([false, false, false]);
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
