import { createHmac } from "node:crypto";
import { type Key, keyFromBytes } from "./key.ts";

/** Bytes 0x00 to 0x1f, the key of the vector made with the code of Speicherstadt/steuerzentrale */
export const KEY_BASE64 = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";

export const testKey = (fill?: number): Key => {
  const bytes = fill === undefined ? Uint8Array.from({ length: 32 }, (_, i) => i) : new Uint8Array(32).fill(fill);
  const result = keyFromBytes(bytes);
  if (!result.ok) throw new Error("test key");
  return result.key;
};

/**
 * HKDF-SHA256 written out from RFC 5869 (section 2.2 extract, 2.3 expand) with HMAC only, so the tests do not check
 * the package against the same library call it makes. hkdf.test.ts checks this helper against the RFC's test vector.
 */
export const hkdfByHand = (ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Buffer => {
  const prk = createHmac("sha256", salt.length > 0 ? salt : new Uint8Array(32))
    .update(ikm)
    .digest();
  const blocks: Buffer[] = [];
  let previous: Buffer = Buffer.alloc(0);
  for (let counter = 1; Buffer.concat(blocks).length < length; counter++) {
    previous = createHmac("sha256", prk)
      .update(previous)
      .update(info)
      .update(Buffer.from([counter]))
      .digest();
    blocks.push(previous);
  }
  return Buffer.concat(blocks).subarray(0, length);
};

export const flipBit = (bytes: Uint8Array, index: number): Uint8Array => {
  const copy = Uint8Array.from(bytes);
  copy[index] = (copy[index] ?? 0) ^ 0x01;
  return copy;
};
