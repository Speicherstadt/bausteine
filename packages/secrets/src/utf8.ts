/*
 * Text reaches the cipher and HKDF as UTF-8: the purpose (purpose.ts) and the plain text of text.ts. Not every string
 * of JavaScript has UTF-8 bytes of its own.
 */

/**
 * Whether `text` is text that reaches its bytes unchanged. Buffer.from writes U+FFFD for every unpaired surrogate, so
 * "a\uD800", "a\uDC00" and "a�" would be the same bytes; and what is no string turns into one on the way, every
 * plain object into the same "[object Object]".
 */
export const isWellFormedText = (text: string): boolean => typeof text === "string" && Buffer.from(text, "utf8").toString("utf8") === text;
