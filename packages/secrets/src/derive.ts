import { hkdfSync } from "node:crypto";
import { type Key, keyBytes } from "./key.ts";
import { requirePurpose } from "./purpose.ts";

/*
 * Subkeys with HKDF-SHA256 (RFC 5869). The label in `info` separates the uses of one master key: a subkey for one
 * purpose says nothing about the subkey for another, nor about the keys bytes.ts derives per file.
 */

const LABEL = "speicherstadt/secrets/v1/subkey\n";
/** RFC 5869 limits the output to 255 hash lengths; a subkey longer than one SHA-512 block has no use here */
const MAX_LENGTH = 64;

/**
 * A key for one purpose, for example the HMAC key for object names in a bucket. The same key and purpose always give
 * the same subkey; rotating the master key changes every subkey.
 */
export const deriveKey = (key: Key, purpose: string, length = 32): Uint8Array<ArrayBuffer> => {
  requirePurpose("deriveKey", purpose);
  if (!Number.isInteger(length) || length < 16 || length > MAX_LENGTH) throw new Error(`deriveKey: length must be 16 to ${MAX_LENGTH} bytes`);
  return new Uint8Array(hkdfSync("sha256", keyBytes(key), new Uint8Array(0), Buffer.from(LABEL + purpose, "utf8"), length));
};
