import type { Key } from "./key.ts";
import { decryptText, encryptText, keyIdOfText } from "./text.ts";

/*
 * The check value of a store: one known text encrypted with the current key. The app keeps it next to its data and
 * verifies it at start, so a wrong key stops the start before anything is written with it, even while the store holds
 * no secret yet. Where the value lives is the app's choice; these functions only make and verify it.
 */

const CONTENT = "speicherstadt/secrets check value";

export type CheckResult =
  /** `current` is false while the value was written with an older key of the ring: renew it after the rotation */
  { ok: true; current: boolean } | { ok: false; reason: "not_a_secret" | "unknown_key" | "invalid"; keyId: string | undefined };

export const createCheckValue = (key: Key, purpose: string): string => encryptText(key, purpose, CONTENT);

/** `keys[0]` is the current key, the others are old ones that may still open the value during a rotation */
export const verifyCheckValue = (keys: readonly Key[], purpose: string, value: string): CheckResult => {
  const keyId = keyIdOfText(value);
  const opened = decryptText(keys, purpose, value);
  if (!opened.ok) return { ok: false, reason: opened.reason, keyId };
  if (opened.value !== CONTENT) return { ok: false, reason: "invalid", keyId };
  const current = keys[0];
  return { ok: true, current: current !== undefined && decryptText([current], purpose, value).ok };
};
