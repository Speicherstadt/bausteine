import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { type Key, keyBytes, keysWithId } from "./key.ts";
import { joined } from "./memory.ts";
import { requirePurpose } from "./purpose.ts";
import { isWellFormedText } from "./utf8.ts";

/*
 * Encrypted text for database columns: AES-256-GCM, stored as "v1.<key id>." + base64url(nonce ‖ tag ‖ ciphertext).
 * The purpose (for example table, column and row) and the key id are the additional authenticated data, so a value
 * cannot be moved to another place and its key id cannot be rewritten. The format is the one of Speicherstadt/
 * steuerzentrale (apps/zentrale/src/modules/geheim/verschluesseln.ts), bit for bit.
 *
 * Nonce: 96 random bits (NIST SP 800-38D, section 8.2.2). With random nonces one key must not encrypt more than 2^32
 * values (section 8.3), check values among them (check-value.ts); files go through bytes.ts, which has no such limit.
 */

const VERSION = "v1";
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;

export type TextResult = { ok: true; value: string } | { ok: false; reason: "not_a_secret" | "unknown_key" | "invalid" };

const additionalData = (purpose: string, id: string) => Buffer.from(`${purpose}\n${id}`, "utf8");

export const encryptText = (key: Key, purpose: string, plaintext: string): string => {
  requirePurpose("encryptText", purpose);
  // As UTF-8 an unpaired surrogate is U+FFFD, and bytes passed for text are read as UTF-8 later: decryptText would
  // return another text than the one stored here, without an error. The message must not quote the text.
  if (!isWellFormedText(plaintext)) throw new Error("encryptText needs a plain text: text that has no unpaired surrogate");
  const nonce = randomBytes(NONCE_LENGTH);
  const cipher = createCipheriv("aes-256-gcm", keyBytes(key), nonce);
  cipher.setAAD(additionalData(purpose, key.id));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `${VERSION}.${key.id}.${Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url")}`;
};

/** The parts of a stored value, or undefined for anything that is not one */
const parse = (value: string): { id: string; payload: string } | undefined => {
  const match = /^v1\.([0-9a-f]{8})\.([A-Za-z0-9_-]+)$/.exec(value);
  return match?.[1] && match[2] ? { id: match[1], payload: match[2] } : undefined;
};

/** The id of the key a stored value was encrypted with, or undefined for anything else */
export const keyIdOfText = (value: string): string | undefined => parse(value)?.id;

const open = (key: Key, purpose: string, raw: Buffer): string | undefined => {
  try {
    // Without authTagLength Node accepts shorter tags, which are forged in few attempts
    const decipher = createDecipheriv("aes-256-gcm", keyBytes(key), raw.subarray(0, NONCE_LENGTH), { authTagLength: TAG_LENGTH });
    decipher.setAAD(additionalData(purpose, key.id));
    decipher.setAuthTag(raw.subarray(NONCE_LENGTH, NONCE_LENGTH + TAG_LENGTH));
    // Read from memory of its own: Buffer.concat would leave a short plain text in the pool (memory.ts)
    const plaintext = joined([decipher.update(raw.subarray(NONCE_LENGTH + TAG_LENGTH)), decipher.final()]);
    return Buffer.from(plaintext.buffer).toString("utf8");
  } catch {
    return undefined;
  }
};

/**
 * The plain text, with whichever of `keys` the value names: pass the current key and, during a rotation, the old ones.
 * Errors come back as values, never as plain text.
 */
export const decryptText = (keys: readonly Key[], purpose: string, value: string): TextResult => {
  const parsed = parse(value);
  if (!parsed) return { ok: false, reason: "not_a_secret" };
  const candidates = keysWithId(keys, parsed.id);
  if (candidates.length === 0) return { ok: false, reason: "unknown_key" };
  const raw = Buffer.from(parsed.payload, "base64url");
  if (raw.length < NONCE_LENGTH + TAG_LENGTH) return { ok: false, reason: "invalid" };
  // The decoder ignores spare bits in the last character and a character that stands for no byte. Only the spelling
  // encryptText writes is the value, so a stored value cannot be changed without notice.
  if (raw.toString("base64url") !== parsed.payload) return { ok: false, reason: "invalid" };
  // Nothing was written under a purpose that is no text or does not keep its bytes (purpose.ts)
  if (!isWellFormedText(purpose)) return { ok: false, reason: "invalid" };
  for (const key of candidates) {
    const plaintext = open(key, purpose, raw);
    if (plaintext !== undefined) return { ok: true, value: plaintext };
  }
  return { ok: false, reason: "invalid" };
};
