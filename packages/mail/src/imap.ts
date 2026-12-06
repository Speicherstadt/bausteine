/*
 * IMAP with mandatory TLS and targeted deletion, from Haben and Belegt. Without doSTARTTLS, imapflow uses STARTTLS
 * only when advertised and otherwise authenticates in plaintext; with doSTARTTLS: true it aborts.
 */
import { type MailAccess, type Timeouts, timeouts } from "./access.ts";

/** Options for new ImapFlow() */
export function imapOptions(access: MailAccess, limits?: Timeouts) {
  const { connectMs, socketMs } = timeouts(limits);
  const { host, port, security, user = "", password, accessToken } = access;
  return {
    host,
    port,
    secure: security === "tls",
    // With secure: true, doSTARTTLS must not be set (imapflow: "Misconfiguration")
    ...(security === "tls" ? {} : { doSTARTTLS: security === "starttls" }),
    auth: accessToken ? { user, accessToken } : { user, pass: password ?? "" },
    connectionTimeout: connectMs,
    greetingTimeout: connectMs,
    socketTimeout: socketMs,
    logger: false as const,
  };
}

/**
 * Whether the server can delete or move a single message without affecting others. Without UIDPLUS (UID EXPUNGE,
 * RFC 4315), EXPUNGE removes every message marked \Deleted in the mailbox, including those flagged by other clients;
 * moving also works via MOVE (RFC 6851), otherwise imapflow falls back to COPY + EXPUNGE.
 */
export function supportsTargeted(capabilities: { has(name: string): boolean }, action: "delete" | "move"): boolean {
  return capabilities.has("UIDPLUS") || (action === "move" && capabilities.has("MOVE"));
}
