import { createHash } from "node:crypto";
import { authenticate, digest, random, scopes } from "./clients.ts";
import type { OAuthClient, OAuthGrant, OAuthTransaction } from "./store.ts";

// OAuth 2.1 draft 13 §3.2.4 distinguishes missing fields from invalid credentials.
const incomplete = { error: "invalid_request" } as const;
const invalid = { error: "invalid_grant" } as const;
const accessSeconds = 3600;
const refreshMs = 30 * 86_400_000;

async function issue(tx: OAuthTransaction, grant: OAuthGrant, refresh: boolean, now: number) {
  const accessToken = random();
  const refreshToken = refresh ? random() : null;
  const accessExpiresAt = now + accessSeconds * 1000;
  await tx.saveGrant({
    ...grant,
    tokens: {
      accessHash: digest(accessToken),
      accessExpiresAt,
      refreshHash: refreshToken && digest(refreshToken),
      expiresAt: refresh ? now + refreshMs : accessExpiresAt,
    },
  });
  return {
    access_token: accessToken,
    token_type: "Bearer",
    expires_in: accessSeconds,
    scope: grant.scopes.join(" "),
    ...(refreshToken ? { refresh_token: refreshToken } : {}),
  };
}

async function exchange(tx: OAuthTransaction, client: OAuthClient, form: URLSearchParams, supported: readonly string[]) {
  const code = form.get("code");
  if (!code) return incomplete;
  const verifier = form.get("code_verifier") ?? "";
  const error = verifier ? invalid : incomplete;
  const grant = await tx.grant(digest(code));
  if (!grant || grant.clientId !== client.id || grant.resource !== form.get("resource")) return error;
  // RFC 7636 §4.6 and OAuth 2.1 draft 13 §10.2: an optional redirect_uri must still match.
  const uri = form.get("redirect_uri");
  const bound =
    (uri === null || uri === grant.redirectUri) &&
    /^[a-zA-Z0-9._~-]{43,128}$/.test(verifier) &&
    createHash("sha256").update(verifier).digest("base64url") === grant.challenge;
  // OAuth 2.1 draft 13 §7.5.3: the code alone must not let a third party revoke a connection.
  if (grant.tokens) {
    if (bound) await tx.revoke(grant.codeHash, "code_reuse");
    return error;
  }
  const now = Date.now();
  if (!bound || grant.codeExpiresAt <= now) {
    await tx.revoke(grant.codeHash, "invalid_exchange");
    return error;
  }
  if (!grant.scopes.every((s) => supported.includes(s) && client.scopes.includes(s))) return invalid;
  return issue(tx, grant, client.refresh, now);
}

async function rotate(tx: OAuthTransaction, client: OAuthClient, form: URLSearchParams, supported: readonly string[]) {
  const token = form.get("refresh_token");
  if (!token) return incomplete;
  if (!client.refresh) return invalid;
  const hash = digest(token);
  const id = await tx.codeForRefresh(hash);
  const grant = id ? await tx.grant(id) : undefined;
  if (!grant?.tokens || grant.clientId !== client.id || grant.resource !== form.get("resource")) return invalid;
  // RFC 9700 §4.14.2: an immediate retry and a copied bearer token are indistinguishable.
  if (grant.tokens.refreshHash !== hash) {
    await tx.revoke(grant.codeHash, "refresh_reuse");
    return invalid;
  }
  const now = Date.now();
  if (grant.tokens.expiresAt <= now) return invalid;
  if (form.has("scope") && scopes(form.get("scope"), grant.scopes)?.length !== grant.scopes.length) return { error: "invalid_scope" } as const;
  if (!grant.scopes.every((s) => supported.includes(s) && client.scopes.includes(s))) return invalid;
  return issue(tx, grant, true, now);
}

export async function redeem(tx: OAuthTransaction, form: URLSearchParams, header: string | null, supported: readonly string[]) {
  const client = await authenticate(tx, form, header);
  if (!client) return { error: "invalid_client" } as const;
  const type = form.get("grant_type");
  if (!type) return incomplete;
  if (type === "authorization_code") return exchange(tx, client, form, supported);
  if (type === "refresh_token") return rotate(tx, client, form, supported);
  return { error: "unsupported_grant_type" } as const;
}
