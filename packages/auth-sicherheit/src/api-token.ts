import { createHash, randomBytes } from "node:crypto";

/*
 * API-Tokens: 32 Zufallsbytes (256 Bit) in base64url hinter einem Präfix wie "hb_". Das Präfix zeigt, wozu ein Token gehört,
 * und lässt Secret-Scanner (GitHub Secret Scanning, gitleaks) es finden. Gespeichert wird nur der SHA-256 als Hex; bei 256 Bit
 * Zufall braucht es kein langsames Passwort-Hashing, und weil über den Hash gesucht wird, braucht es keinen Vergleich in
 * konstanter Zeit.
 */

const PRAEFIX = /^[a-z][a-z0-9]{0,9}_$/;
/** So viele Zeichen nach dem Präfix zeigt die Liste der Tokens, damit man sie unterscheiden kann */
const ANZEIGE_ZEICHEN = 4;

export interface NeuesApiToken {
  /** Klartext, nur einmal beim Anlegen zeigen */
  token: string;
  /** Wird gespeichert und beim Anmelden gesucht */
  hash: string;
  /** Anfang des Tokens für die Anzeige, z. B. "hb_Xa3f" */
  anzeige: string;
}

function pruefePraefix(praefix: string): void {
  if (!PRAEFIX.test(praefix)) throw new Error(`Ungültiges Präfix für API-Tokens: ${praefix} (Kleinbuchstaben und Ziffern, endet auf _)`);
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function erzeugeApiToken(praefix: string): NeuesApiToken {
  pruefePraefix(praefix);
  const token = `${praefix}${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashApiToken(token), anzeige: token.slice(0, praefix.length + ANZEIGE_ZEICHEN) };
}

/**
 * Das Token aus "Authorization: Bearer …", nur mit einem der Präfixe; sonst null. So landet ein fremdes Token (etwa das
 * einer anderen App im selben Header) nie als Suche in der Datenbank.
 */
export function bearerToken(headers: Headers, praefixe: readonly string[]): string | null {
  for (const p of praefixe) pruefePraefix(p);
  const token = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1];
  return token && praefixe.some((p) => token.startsWith(p) && token.length > p.length) ? token : null;
}
