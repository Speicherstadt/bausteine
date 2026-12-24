import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { isUint8Array } from "node:util/types";
import { type Key, keyBytes, keysWithId } from "./key.ts";
import { joined } from "./memory.ts";
import { requirePurpose } from "./purpose.ts";
import { isWellFormedText } from "./utf8.ts";

/*
 * Encrypted bytes for files and objects. Layout, all lengths in bytes:
 *
 *   magic "SPSC" (4) | format version 0x01 (1) | key id (4) | salt (32) | nonce (12) | tag (16) | ciphertext
 *
 * Every value has its own key: HKDF-SHA256 (RFC 5869) over the master key with the random salt and the label below.
 * AES-256-GCM then runs once per key, so the limit of 2^32 encryptions per key that NIST SP 800-38D (section 8.3)
 * sets for random nonces does not bind the master key. The nonce is random all the same (section 8.2.2).
 *
 * Additional authenticated data: the first 41 bytes (magic, version, key id, salt) followed by the purpose. A changed
 * header or a value read under another purpose (for example another object name) fails to decrypt.
 */

const MAGIC = Buffer.from("SPSC", "ascii");
const FORMAT = 1;
const ID_LENGTH = 4;
const SALT_LENGTH = 32;
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;
const PREFIX_LENGTH = MAGIC.length + 1 + ID_LENGTH + SALT_LENGTH;
/** Bytes added to the plaintext */
export const BYTES_OVERHEAD = PREFIX_LENGTH + NONCE_LENGTH + TAG_LENGTH;
const LABEL = Buffer.from("speicherstadt/secrets/v1/bytes", "utf8");

/*
 * Bytes come back over an ArrayBuffer of their own (the type says so): they can go to fetch, Blob or Web Crypto as they
 * are, and `.buffer` holds nothing else. On the way there the plain bytes lie in memory of their own as well, never in
 * the pool Node's small Buffers share (memory.ts).
 */
export type BytesResult = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; reason: "not_a_secret" | "unknown_key" | "invalid" };

const valueKey = (key: Key, salt: Uint8Array) => new Uint8Array(hkdfSync("sha256", keyBytes(key), salt, LABEL, 32));

const additionalData = (prefix: Uint8Array, purpose: string) => Buffer.concat([prefix, Buffer.from(purpose, "utf8")]);

export const encryptBytes = (key: Key, purpose: string, plaintext: Uint8Array): Uint8Array<ArrayBuffer> => {
  requirePurpose("encryptBytes", purpose);
  // The cipher takes text too and encrypts its UTF-8, with U+FFFD for every unpaired surrogate (utf8.ts): the bytes
  // that come back would not be the text that went in. Text goes through encryptText.
  if (!isUint8Array(plaintext)) throw new Error("encryptBytes needs the plain bytes as a Uint8Array");
  const salt = randomBytes(SALT_LENGTH);
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", valueKey(key, salt), nonce);
  const prefix = Buffer.concat([MAGIC, Buffer.from([FORMAT]), Buffer.from(key.id, "hex"), salt]);
  cipher.setAAD(additionalData(prefix, purpose));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return new Uint8Array(Buffer.concat([prefix, nonce, cipher.getAuthTag(), ciphertext]));
};

/** The id of the key the bytes were encrypted with, or undefined for anything that is not a value of this format */
export const keyIdOfBytes = (sealed: Uint8Array): string | undefined => {
  if (sealed.length < BYTES_OVERHEAD) return undefined;
  const buffer = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  if (!buffer.subarray(0, MAGIC.length).equals(MAGIC) || buffer[MAGIC.length] !== FORMAT) return undefined;
  return buffer.subarray(MAGIC.length + 1, MAGIC.length + 1 + ID_LENGTH).toString("hex");
};

const open = (key: Key, purpose: string, sealed: Buffer): Uint8Array<ArrayBuffer> | undefined => {
  const prefix = sealed.subarray(0, PREFIX_LENGTH);
  const nonce = sealed.subarray(PREFIX_LENGTH, PREFIX_LENGTH + NONCE_LENGTH);
  try {
    // Without authTagLength Node accepts shorter tags, which are forged in few attempts
    const decipher = createDecipheriv("aes-256-gcm", valueKey(key, prefix.subarray(PREFIX_LENGTH - SALT_LENGTH)), nonce, { authTagLength: TAG_LENGTH });
    decipher.setAAD(additionalData(prefix, purpose));
    decipher.setAuthTag(sealed.subarray(PREFIX_LENGTH + NONCE_LENGTH, BYTES_OVERHEAD));
    return joined([decipher.update(sealed.subarray(BYTES_OVERHEAD)), decipher.final()]);
  } catch {
    return undefined;
  }
};

/**
 * The plain bytes, with whichever of `keys` the value names. Errors come back as values, never as plain bytes; nothing
 * is returned before the whole value is authenticated.
 */
export const decryptBytes = (keys: readonly Key[], purpose: string, sealed: Uint8Array): BytesResult => {
  const id = keyIdOfBytes(sealed);
  if (id === undefined) return { ok: false, reason: "not_a_secret" };
  const candidates = keysWithId(keys, id);
  if (candidates.length === 0) return { ok: false, reason: "unknown_key" };
  // Nothing was written under a purpose that is no text or does not keep its bytes (purpose.ts)
  if (!isWellFormedText(purpose)) return { ok: false, reason: "invalid" };
  const buffer = Buffer.from(sealed.buffer, sealed.byteOffset, sealed.byteLength);
  for (const key of candidates) {
    const plaintext = open(key, purpose, buffer);
    if (plaintext) return { ok: true, bytes: plaintext };
  }
  return { ok: false, reason: "invalid" };
};
