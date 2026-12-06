/**
 * Connection security: `tls` from the start (SMTP 465, IMAP 993), `starttls` after the greeting and only if the
 * upgrade succeeds (SMTP 587, IMAP 143), `none` only by explicit choice for a server on the local network.
 */
export type Security = "tls" | "starttls" | "none";

export interface MailAccess {
  host: string;
  port: number;
  security: Security;
  user?: string;
  password?: string;
  /** OAuth 2 (XOAUTH2) instead of a password, e.g. for Microsoft 365 and Gmail */
  accessToken?: string;
}

export interface Timeouts {
  /** Connection and server greeting; defaults to 20 s */
  connectMs?: number;
  /** Idle socket timeout; defaults to 60 s */
  socketMs?: number;
}

export const timeouts = ({ connectMs = 20_000, socketMs = 60_000 }: Timeouts = {}) => ({ connectMs, socketMs });

/** First line only, truncated: nodemailer and imapflow errors can include protocol commands, responses, and credentials */
export function errorText(error: unknown, maxLength = 300): string {
  const text = error instanceof Error ? error.message : String(error);
  return (text.split("\n")[0] ?? "").slice(0, maxLength);
}
