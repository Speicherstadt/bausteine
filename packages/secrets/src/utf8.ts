/*
 * Text reaches the cipher and HKDF as UTF-8: the purpose (purpose.ts) and the plain text of text.ts. Not every string
 * of JavaScript has UTF-8 bytes of its own.
 */

/**
 * Whether `text` is text that reaches its bytes unchanged. As UTF-8 every unpaired surrogate is written as U+FFFD, so
 * "a\uD800", "a\uDC00" and "a�" would be the same bytes; and what is no string turns into one on the way, every
 * plain object into the same "[object Object]".
 *
 * Read unit by unit, without making the bytes: plain texts come through here, and Buffer.from would leave a copy of a
 * short one in the pool Node's small Buffers share (memory.ts).
 */
export const isWellFormedText = (text: string): boolean => {
  if (typeof text !== "string") return false;
  for (let index = 0; index < text.length; index++) {
    const unit = text.charCodeAt(index);
    if (unit < 0xd800 || unit > 0xdfff) continue;
    // A surrogate: well-formed only as a high one (up to U+DBFF) with a low one (from U+DC00) right behind it
    const next = text.charCodeAt(index + 1);
    if (unit > 0xdbff || !(next >= 0xdc00 && next <= 0xdfff)) return false;
    index++;
  }
  return true;
};
