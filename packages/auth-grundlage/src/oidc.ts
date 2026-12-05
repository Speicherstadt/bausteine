/*
 * Kennung eines Kontos beim OIDC-Anbieter: Issuer und sub zusammen. Ein sub gilt nur beim Anbieter, der es vergibt
 * (OpenID Connect Core 1.0, Abschnitt 2); nach einem Wechsel des Issuers passt so kein altes Konto mehr.
 */

const ohneSchraegstrich = (issuer: string) => issuer.replace(/\/$/, "");

/** Wert für account.account_id */
export const oidcKennung = (issuer: string, sub: string) => JSON.stringify([ohneSchraegstrich(issuer), sub]);

/**
 * Für accountSubject in genericOAuth. Ohne sub gibt es keine Kennung: "" lehnt Better Auth ab, sonst teilten sich alle
 * Anmeldungen ohne sub ein Konto.
 */
export const oidcKontoKennung =
  (issuer: string) =>
  ({ profile }: { profile: Record<string, unknown> }) =>
    typeof profile.sub === "string" && profile.sub ? oidcKennung(issuer, profile.sub) : "";
