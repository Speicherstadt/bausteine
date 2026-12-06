/*
 * For apps that assemble raw mail themselves (Steuerzentrale without nodemailer): RFC 2047 headers and RFC 2045 Base64
 * body encoding. Base64 in the body prevents a standalone "." line from ending DATA (RFC 5321, Section 4.5.2).
 */

/** Encodes a UTF-8 header value into 45-byte encoded-words (at most 75 chars, RFC 2047, Section 2) without splitting UTF-8 code points */
export function headerValue(text: string): string {
  // Line breaks would start a new header line
  const singleLine = text.replace(/[\r\n]+/g, " ");
  if (/^[\x20-\x7e]*$/.test(singleLine) && !singleLine.includes("=?")) return singleLine;
  const bytes = Buffer.from(singleLine, "utf8");
  const chunks: string[] = [];
  for (let i = 0; i < bytes.length; ) {
    let end = Math.min(i + 45, bytes.length);
    while (end < bytes.length && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
    chunks.push(`=?UTF-8?B?${bytes.subarray(i, end).toString("base64")}?=`);
    i = end;
  }
  return chunks.join("\r\n ");
}

/** Encodes text as Base64 wrapped at 76 characters (RFC 2045, Section 6.8), normalizing line endings to CRLF first */
export function base64Text(text: string): string {
  return Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8")
    .toString("base64")
    .replace(/(.{76})(?=.)/g, "$1\r\n");
}
