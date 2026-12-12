import { describe, expect, it } from "vitest";
import { keyFromBytes, keyId, parseKey } from "./key.ts";
import { KEY_BASE64 } from "./test-helpers.ts";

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
    // base64url ("_" for "/") and missing padding are not what `openssl rand -base64 32` prints
    expect(parseKey(Buffer.alloc(32, 0xff).toString("base64url")).ok).toBe(false);
    expect(parseKey(Buffer.alloc(32, 0xff).toString("base64")).ok).toBe(true);
  });
});
