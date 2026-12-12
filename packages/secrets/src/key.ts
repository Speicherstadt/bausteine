import { createHash } from "node:crypto";
import { isUint8Array } from "node:util/types";

/** AES-256: the key is 32 bytes */
export const KEY_LENGTH = 32;

export type Key = { readonly id: string; readonly bytes: Uint8Array };

export type KeyResult = { ok: true; key: Key } | { ok: false };

/**
 * The id of a key: the first 8 hex digits of its SHA-256. It is stored with every value, so a value names the key that
 * opens it; 32 bits of a hash reveal nothing usable about a 256-bit key.
 */
export const keyId = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex").slice(0, 8);

/** Only bytes are a key: of a string of 32 characters, Uint8Array.from would make a key that is 0 for every letter */
export const keyFromBytes = (bytes: Uint8Array): KeyResult => {
  if (!isUint8Array(bytes) || bytes.length !== KEY_LENGTH) return { ok: false };
  const copy = Uint8Array.from(bytes);
  return { ok: true, key: { id: keyId(copy), bytes: copy } };
};

const ID = /^[0-9a-f]{8}$/;

/**
 * The bytes of `key`, for a cipher or a KDF. A key is a plain object, so one can be put together by hand, and nothing
 * else stops what is no key: AES refuses a wrong length, but takes text; HKDF takes any length, an empty one too; and
 * a value written under an id that is not 8 hex digits is never read again.
 */
export const keyBytes = (key: Key): Uint8Array => {
  if (!isUint8Array(key.bytes) || key.bytes.length !== KEY_LENGTH || typeof key.id !== "string" || !ID.test(key.id)) {
    throw new Error("not a key: 32 bytes and an id of 8 hex digits, as parseKey, keyFromBytes and loadKeyFile return it");
  }
  return key.bytes;
};

/**
 * A key from standard base64, as `openssl rand -base64 32` prints it. Anything else is refused: Node's decoder skips
 * characters it does not know, so a mistyped key would otherwise become a different, shorter one.
 */
export const parseKey = (base64: string): KeyResult => {
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return { ok: false };
  return keyFromBytes(new Uint8Array(Buffer.from(base64, "base64")));
};

/** The keys whose id is `id`. Ids are 32 bits, so two keys of one ring can share one; then both are tried. */
export const keysWithId = (keys: readonly Key[], id: string): readonly Key[] => keys.filter((key) => key.id === id);
