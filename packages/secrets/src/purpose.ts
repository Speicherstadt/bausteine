/*
 * The purpose names the place of a value (text.ts, bytes.ts) or the use of a subkey (derive.ts). It is authenticated,
 * or derived from, as UTF-8, and two purposes must never come out as the same bytes.
 */

/**
 * Whether `purpose` is text that reaches its bytes unchanged. Buffer.from writes U+FFFD for every unpaired surrogate,
 * so "a\uD800", "a\uDC00" and "a\uFFFD" would be one purpose; and what is no string turns into one on the way, every
 * plain object into the same "[object Object]". Empty is left to the caller: only writing refuses it.
 */
export const isPurpose = (purpose: string): boolean => typeof purpose === "string" && Buffer.from(purpose, "utf8").toString("utf8") === purpose;

/** For what encrypts or derives: an empty purpose binds nothing either */
export const requirePurpose = (caller: string, purpose: string): void => {
  if (purpose === "" || !isPurpose(purpose)) throw new Error(`${caller} needs a purpose: text that is not empty and has no unpaired surrogate`);
};
