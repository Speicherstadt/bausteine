import { hkdfSync } from "node:crypto";
import { type Key, keyBytes } from "./key.ts";
import { requirePurpose } from "./purpose.ts";

/*
 * Subkeys with HKDF-SHA256 (RFC 5869). The label in `info` separates the uses of one master key: a subkey for one
 * purpose says nothing about the subkey for another, nor about the keys bytes.ts derives per file.
 */

const LABEL = Buffer.from("speicherstadt/secrets/v1/subkey\n", "utf8");
/** RFC 5869 limits the output to 255 hash lengths; a subkey longer than one SHA-512 block has no use here */
const MAX_LENGTH = 64;

/**
 * `info`: the label (32 bytes), the length of the subkey as 2 bytes big-endian, the purpose as UTF-8. HKDF-Expand cuts
 * one stream to the length asked for (RFC 5869, section 2.3), so without the length in here a shorter subkey would be
 * the start of a longer one; TLS 1.3 binds it the same way (RFC 8446, section 7.1, HkdfLabel). Label and length have a
 * fixed width and stand before the purpose: no purpose reaches into them, and two pairs of length and purpose never
 * share an `info`.
 */
const info = (purpose: string, length: number) => {
  const lengthBytes = Buffer.alloc(2);
  lengthBytes.writeUInt16BE(length);
  return Buffer.concat([LABEL, lengthBytes, Buffer.from(purpose, "utf8")]);
};

/**
 * A key for one purpose, for example the HMAC key for object names in a bucket. The same key, purpose and length always
 * give the same subkey, another length gives an unrelated one; rotating the master key changes every subkey.
 */
export const deriveKey = (key: Key, purpose: string, length = 32): Uint8Array<ArrayBuffer> => {
  requirePurpose("deriveKey", purpose);
  if (!Number.isInteger(length) || length < 16 || length > MAX_LENGTH) throw new Error(`deriveKey: length must be 16 to ${MAX_LENGTH} bytes`);
  return new Uint8Array(hkdfSync("sha256", keyBytes(key), new Uint8Array(0), info(purpose, length), length));
};
