import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { keyFromBytes, keyId, parseKey } from "./key.ts";
import { KEY_BASE64, poolHolds, sharedPool } from "./test-helpers.ts";

describe("Key", () => {
  it("reads 32 bytes of base64 and names the key like Steuerzentrale does", () => {
    const result = parseKey(KEY_BASE64);
    expect(result.ok).toBe(true);
    // Id printed by schluesselAus() of Speicherstadt/steuerzentrale @ d8e7a57 for this key
    if (result.ok) expect(result.key.id).toBe("630dcd29");
    expect(keyId(Uint8Array.from({ length: 32 }, (_, i) => i))).toBe("630dcd29");
    // schluesselAus() there takes the key without its padding too; a key configured like that keeps working
    const unpadded = parseKey(KEY_BASE64.replace("=", ""));
    expect(unpadded.ok && unpadded.key.id).toBe("630dcd29");
  });

  it("keeps its own copy of the bytes", () => {
    const bytes = new Uint8Array(32).fill(7);
    const result = keyFromBytes(bytes);
    bytes.fill(0);
    if (!result.ok) throw new Error("key");
    expect(result.key.bytes[0]).toBe(7);
  });

  it("Angriff: an app that hands out the memory behind one of its small Buffers does not hand out the key", () => {
    // Under Node that memory is the pool all small Buffers share (test-helpers.ts). Under Bun this shows nothing.
    const bytes = randomBytes(32);
    const before = sharedPool();
    expect(parseKey(bytes.toString("base64")).ok).toBe(true);
    expect(parseKey(bytes.toString("base64url")).ok).toBe(true);
    expect(poolHolds([before, sharedPool()], bytes)).toBe(false);
    // The search does find what a Buffer holds
    expect(poolHolds([Buffer.from(bytes).buffer], bytes)).toBe(true);
  });

  it("Angriff: a key of the wrong length", () => {
    expect(parseKey(Buffer.alloc(16).toString("base64")).ok).toBe(false);
    expect(parseKey(Buffer.alloc(33).toString("base64")).ok).toBe(false);
    expect(parseKey("").ok).toBe(false);
    expect(keyFromBytes(new Uint8Array(31)).ok).toBe(false);
  });

  it("Angriff: text handed over as bytes does not become a key of zeros", () => {
    // Uint8Array.from reads a string character by character and every letter as 0: a passphrase of 32 characters
    // would be the same key for everybody
    expect(Uint8Array.from("correct horse battery staple, ok" as unknown as number[])).toEqual(new Uint8Array(32));
    expect(keyFromBytes("correct horse battery staple, ok" as unknown as Uint8Array).ok).toBe(false);
    // 32 numbers that are no bytes: only the lower half of each would be kept
    expect(keyFromBytes(new Uint16Array(32).fill(0xabcd) as unknown as Uint8Array).ok).toBe(false);
    expect(keyFromBytes(Array.from({ length: 32 }, (_, i) => i * 100) as unknown as Uint8Array).ok).toBe(false);
    expect(keyFromBytes(Buffer.alloc(32, 7)).ok).toBe(true);
  });

  it("Angriff: characters the decoder would skip do not shorten or change the key", () => {
    // Node decodes this to the same 32 bytes as KEY_BASE64 and skips the blank
    const withBlank = `${KEY_BASE64.slice(0, 10)} ${KEY_BASE64.slice(10)}`;
    expect(Buffer.from(withBlank, "base64").equals(Buffer.from(KEY_BASE64, "base64"))).toBe(true);
    expect(parseKey(withBlank).ok).toBe(false);
    expect(parseKey(`${KEY_BASE64}\n`).ok).toBe(false);
    expect(parseKey(Buffer.alloc(32, 0xff).toString("base64")).ok).toBe(true);
  });

  it("reads one key in four spellings: standard base64 or base64url, with or without padding", () => {
    // These bytes need "+" and "/" in standard base64, "-" and "_" in base64url
    const bytes = Uint8Array.from({ length: 32 }, (_, i) => (i % 2 === 0 ? 0xfb : 0xff));
    const standard = Buffer.from(bytes).toString("base64");
    // Without padding, as schreibzeug @ 3cc9ad1 writes its key file (apps/server/src/auth/secret.ts)
    const url = Buffer.from(bytes).toString("base64url");
    expect([standard, url]).toEqual(["+//7//v/+//7//v/+//7//v/+//7//v/+//7//v/+/8=", "-__7__v_-__7__v_-__7__v_-__7__v_-__7__v_-_8"]);
    for (const spelling of [standard, standard.replace("=", ""), url, `${url}=`]) {
      const parsed = parseKey(spelling);
      expect(parsed.ok && Buffer.from(parsed.key.bytes).equals(bytes)).toBe(true);
      expect(parsed.ok && parsed.key.id).toBe(keyId(bytes));
    }
  });

  it("Angriff: the two alphabets mixed in one key are neither spelling", () => {
    const standard = Buffer.alloc(32, 0xfb).toString("base64");
    const url = Buffer.alloc(32, 0xfb).toString("base64url");
    // Node decodes every one of these to the same 32 bytes
    for (const mixed of [standard.replace("+", "-"), standard.replace("/", "_"), url.replace("-", "+"), url.replace("_", "/")]) {
      expect(Buffer.from(mixed, "base64").equals(Buffer.alloc(32, 0xfb))).toBe(true);
      expect(parseKey(mixed).ok).toBe(false);
    }
  });

  it("Angriff: a mistyped end of the key does not pass as the same key", () => {
    // The last character holds 4 bits of the key and 2 spare ones, which the decoder ignores: "9", "+" and "/" in
    // place of the "8" give the same 32 bytes, as does a padding that is too long
    const unpadded = KEY_BASE64.replace("=", "");
    const respelled = [`${unpadded.slice(0, -1)}9=`, `${unpadded.slice(0, -1)}9`, `${unpadded.slice(0, -1)}-`, `${KEY_BASE64}=`, `${unpadded}==`];
    for (const spelling of respelled) {
      expect(Buffer.from(spelling, "base64").equals(Buffer.from(KEY_BASE64, "base64"))).toBe(true);
      expect(parseKey(spelling).ok).toBe(false);
    }
    // Padding inside the key, a key of 31 or 33 bytes in base64url, and what is no text
    expect(parseKey(`${unpadded.slice(0, 20)}=${unpadded.slice(20)}`).ok).toBe(false);
    expect(parseKey(Buffer.alloc(31).toString("base64url")).ok).toBe(false);
    expect(parseKey(Buffer.alloc(33).toString("base64url")).ok).toBe(false);
    expect(parseKey([KEY_BASE64] as unknown as string).ok).toBe(false);
  });
});
