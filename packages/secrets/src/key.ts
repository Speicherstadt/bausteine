import { createHash } from "node:crypto";

/** AES-256: the key is 32 bytes */
export const KEY_LENGTH = 32;

export type Key = { readonly id: string; readonly bytes: Uint8Array };

export type KeyResult = { ok: true; key: Key } | { ok: false };

/**
 * The id of a key: the first 8 hex digits of its SHA-256. It is stored with every value, so a value names the key that
 * opens it; 32 bits of a hash reveal nothing usable about a 256-bit key.
 */
export const keyId = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex").slice(0, 8);

export const keyFromBytes = (bytes: Uint8Array): KeyResult => {
  if (bytes.length !== KEY_LENGTH) return { ok: false };
  const copy = Uint8Array.from(bytes);
  return { ok: true, key: { id: keyId(copy), bytes: copy } };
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
