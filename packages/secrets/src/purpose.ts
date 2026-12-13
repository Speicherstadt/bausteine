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
