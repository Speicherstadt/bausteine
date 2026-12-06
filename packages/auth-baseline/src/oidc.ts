/*
 * Account identifier at an OIDC provider: issuer and sub together. A sub is only scoped to the issuer that minted it
 * (OpenID Connect Core 1.0, Section 2); after switching issuers, no old account matches.
 */

const stripTrailingSlash = (issuer: string) => issuer.replace(/\/$/, "");

/** Value for account.account_id */
export const oidcSubject = (issuer: string, sub: string) => JSON.stringify([stripTrailingSlash(issuer), sub]);

/**
 * For accountSubject in genericOAuth. Without sub there is no identifier: Better Auth rejects "", otherwise all
 * sign-ins missing sub would share a single account.
 */
export const oidcAccountId =
  (issuer: string) =>
  ({ profile }: { profile: Record<string, unknown> }) =>
    typeof profile.sub === "string" && profile.sub ? oidcSubject(issuer, profile.sub) : "";
