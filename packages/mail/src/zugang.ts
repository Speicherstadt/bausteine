/**
 * Wie die Verbindung geschützt ist: `tls` von Anfang an (SMTP 465, IMAP 993), `starttls` nach dem Gruß und nur, wenn es
 * gelingt (SMTP 587, IMAP 143), `keine` nur auf ausdrücklichen Wunsch für einen Server im eigenen Netz.
 */
export type Sicherheit = "tls" | "starttls" | "keine";

export interface MailZugang {
  host: string;
  port: number;
  sicherheit: Sicherheit;
  benutzer?: string;
  passwort?: string;
  /** OAuth 2 (XOAUTH2) statt Passwort, etwa für Microsoft 365 und Gmail */
  accessToken?: string;
}

export interface Zeitlimits {
  /** Verbindung und Gruß des Servers; Standard 20 s */
  verbindenMs?: number;
  /** Stille auf der Leitung; Standard 60 s */
  leitungMs?: number;
}

export const zeitlimits = ({ verbindenMs = 20_000, leitungMs = 60_000 }: Zeitlimits = {}) => ({ verbindenMs, leitungMs });

/** Nur die erste Zeile, gekürzt: Fehlerobjekte von nodemailer und imapflow tragen Befehle, Antworten und Zugangsdaten */
export function fehlerText(fehler: unknown, hoechstens = 300): string {
  const text = fehler instanceof Error ? fehler.message : String(fehler);
  return (text.split("\n")[0] ?? "").slice(0, hoechstens);
}
