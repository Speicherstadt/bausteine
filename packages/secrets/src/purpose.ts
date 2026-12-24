import { isWellFormedText } from "./utf8.ts";

/*
 * The purpose names the place of a value (text.ts, bytes.ts) or the use of a subkey (derive.ts). It is authenticated,
 * or derived from, as UTF-8, and two purposes must never come out as the same bytes: reading refuses a purpose that
 * is not well-formed text (utf8.ts), because nothing was written under it.
 */

/** For what encrypts or derives: an empty purpose binds nothing either */
export const requirePurpose = (caller: string, purpose: string): void => {
  if (purpose === "" || !isWellFormedText(purpose)) throw new Error(`${caller} needs a purpose: text that is not empty and has no unpaired surrogate`);
};

/**
 * The purpose of a place made of parts, for example table, column and row: the parts as a JSON array, as JSON.stringify
 * writes it. Parts joined with a separator are ambiguous ("a:b" + "c" is "a" + "b:c"); from JSON they can be read back,
 * so two lists of parts never share a purpose, and an unpaired surrogate is written as an escape, so the purpose is
 * always well-formed. The spelling is a format: stored values depend on it.
 *
 * A part is text that is not empty, or a safe integer. Anything else is refused, not written the way JSON would: null
 * for undefined and NaN, {} for every plain object, all of them one purpose for many rows. An empty text names no row;
 * beyond 2^53 two ids are one number, and a fraction is spelled differently elsewhere. Such an id, or a bigint, goes in
 * as text.
 */
export const purposeOf = (...parts: readonly (string | number)[]): string => {
  if (parts.length === 0) throw new Error("purposeOf needs at least one part");
  for (const [index, part] of parts.entries()) {
    const usable = typeof part === "string" ? part !== "" : Number.isSafeInteger(part);
    if (!usable) throw new Error(`purposeOf needs every part as text that is not empty or as a safe integer: part ${index + 1} is neither`);
  }
  return JSON.stringify(parts);
};
