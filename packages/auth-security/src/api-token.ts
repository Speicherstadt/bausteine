import { createHash, randomBytes } from "node:crypto";

/*
 * API tokens: 32 random bytes (256 bits) in base64url after a prefix like "hb_". The prefix shows which app a token
 * belongs to and lets secret scanners (GitHub Secret Scanning, gitleaks) find it. Only the SHA-256 hex digest is stored;
 * with 256 bits of entropy slow password hashing is unnecessary, and looking up by hash avoids constant-time comparison.
 */

const PREFIX = /^[a-z][a-z0-9]{0,9}_$/;
/** Number of characters shown after the prefix in token listings so users can tell tokens apart */
const DISPLAY_CHARS = 4;

export interface NewApiToken {
  /** Plaintext token, show only once when created */
  token: string;
  /** Stored and looked up on authentication */
  hash: string;
  /** Leading part of the token for display, e.g. "hb_Xa3f" */
  display: string;
}

function assertPrefix(prefix: string): void {
  if (!PREFIX.test(prefix)) throw new Error(`Invalid API token prefix: ${prefix} (lowercase letters and digits, ending with _)`);
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createApiToken(prefix: string): NewApiToken {
  assertPrefix(prefix);
  const token = `${prefix}${randomBytes(32).toString("base64url")}`;
  return { token, hash: hashApiToken(token), display: token.slice(0, prefix.length + DISPLAY_CHARS) };
}

/**
 * Extracts the token from "Authorization: Bearer …" only if it matches one of the prefixes; otherwise null.
 * Prevents foreign tokens (e.g. from another app sharing the header) from hitting the database lookup.
 */
export function bearerToken(headers: Headers, prefixes: readonly string[]): string | null {
  for (const p of prefixes) assertPrefix(p);
  const token = /^Bearer\s+(\S+)$/i.exec(headers.get("authorization") ?? "")?.[1];
  return token && prefixes.some((p) => token.startsWith(p) && token.length > p.length) ? token : null;
}
