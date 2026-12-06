/*
 * SMTP with mandatory TLS. Otherwise nodemailer uses STARTTLS only when advertised and falls back to plaintext
 * authentication: a network attacker stripping "STARTTLS" from the server response reads the password (RFC 3207,
 * Section 6). requireTLS aborts before AUTH. Combined from Belegt (URL, timeouts) and Haben.
 */
import { type MailAccess, type Security, type Timeouts, timeouts } from "./access.ts";

const DEFAULT_PORT: Record<Security, number> = { tls: 465, starttls: 587, none: 25 };

/**
 * Parses access settings from a URL as in Belegt and soll: `smtps://user@host` (TLS, 465), `smtp://user@host`
 * (STARTTLS, 587), `smtp://host?tls=no` without encryption. Prefer passing the password separately from the environment.
 */
export function smtpAccessFromUrl(url: string, password?: string): MailAccess {
  const parsed = new URL(url);
  if (parsed.protocol !== "smtp:" && parsed.protocol !== "smtps:") throw new Error(`Not an SMTP URL: ${parsed.protocol}`);
  const noTls = parsed.searchParams.get("tls") === "no";
  if (noTls && parsed.protocol === "smtps:") throw new Error("smtps:// always uses TLS; ?tls=no is incompatible");
  const security: Security = parsed.protocol === "smtps:" ? "tls" : noTls ? "none" : "starttls";
  const user = parsed.username ? decodeURIComponent(parsed.username) : undefined;
  return {
    host: parsed.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: Number(parsed.port) || DEFAULT_PORT[security],
    security,
    ...(user ? { user, password: password ?? decodeURIComponent(parsed.password) } : {}),
  };
}

/** Options for nodemailer.createTransport */
export function smtpOptions(access: MailAccess, limits?: Timeouts) {
  const { connectMs, socketMs } = timeouts(limits);
  const { host, port, security, user, password, accessToken } = access;
  return {
    host,
    port,
    secure: security === "tls",
    requireTLS: security === "starttls",
    ignoreTLS: security === "none",
    ...(user ? { auth: accessToken ? { type: "OAuth2" as const, user, accessToken } : { user, pass: password ?? "" } } : {}),
    connectionTimeout: connectMs,
    greetingTimeout: connectMs,
    socketTimeout: socketMs,
    logger: false,
  };
}
