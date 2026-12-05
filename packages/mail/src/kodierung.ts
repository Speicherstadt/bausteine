/*
 * Für Apps, die eine Mail selbst zusammensetzen (Steuerzentrale ohne nodemailer): Kopfzeilen nach RFC 2047 und Text als
 * Base64 nach RFC 2045. Base64 im Text verhindert, dass eine Zeile „.“ das DATA beendet (RFC 5321, 4.5.2).
 */

/** Ein Wert einer Kopfzeile in UTF-8, ein kodiertes Wort je 45 Bytes (höchstens 75 Zeichen, RFC 2047, 2), nie mitten im Zeichen */
export function kopfwert(text: string): string {
  // Zeilenumbrüche würden eine neue Kopfzeile beginnen
  const einzeilig = text.replace(/[\r\n]+/g, " ");
  if (/^[\x20-\x7e]*$/.test(einzeilig) && !einzeilig.includes("=?")) return einzeilig;
  const bytes = Buffer.from(einzeilig, "utf8");
  const stuecke: string[] = [];
  for (let i = 0; i < bytes.length; ) {
    let ende = Math.min(i + 45, bytes.length);
    while (ende < bytes.length && ((bytes[ende] ?? 0) & 0xc0) === 0x80) ende -= 1;
    stuecke.push(`=?UTF-8?B?${bytes.subarray(i, ende).toString("base64")}?=`);
    i = ende;
  }
  return stuecke.join("\r\n ");
}

/** Text als Base64 in Zeilen zu 76 Zeichen (RFC 2045, 6.8), Zeilenenden vorher als CRLF */
export function base64Text(text: string): string {
  return Buffer.from(text.replace(/\r?\n/g, "\r\n"), "utf8")
    .toString("base64")
    .replace(/(.{76})(?=.)/g, "$1\r\n");
}
