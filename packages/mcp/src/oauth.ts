import { allowed, digest, httpsAddress, matches, methods, random, register, scopes } from "./oauth/clients.ts";
import type { OAuthStore, OAuthTransaction } from "./oauth/store.ts";
import { redeem } from "./oauth/tokens.ts";

export type { OAuthClient, OAuthGrant, OAuthStore, OAuthTransaction } from "./oauth/store.ts";

export interface McpOAuthOptions {
  issuer: string;
  resource: string;
  authorizationEndpoint: string;
  registrationEndpoint: string;
  tokenEndpoint: string;
  /** Exact HTTPS callbacks. Local clients can also use HTTP loopback. */
  redirectUris: readonly string[];
  scopes: readonly string[];
  maxUnusedClients?: number;
  transaction: OAuthStore;
}

interface Consent {
  subject: string;
  scopes: readonly string[];
}

function validate(options: McpOAuthOptions, limit: number) {
  const { issuer, resource, authorizationEndpoint, registrationEndpoint, tokenEndpoint, redirectUris, scopes } = options;
  if (![issuer, resource, authorizationEndpoint, registrationEndpoint, tokenEndpoint].every(httpsAddress) || issuer.includes("?"))
    throw new TypeError("Expected HTTPS OAuth URLs");
  if (!redirectUris.every((uri) => httpsAddress(uri) && allowed(uri, redirectUris))) throw new TypeError("Invalid OAuth callback");
  if (!scopes.length || !scopes.every((scope) => /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope))) throw new TypeError("Invalid OAuth scopes");
  if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError("Invalid unused client limit");
}

function metadata({ issuer, resource, authorizationEndpoint, registrationEndpoint, tokenEndpoint, scopes }: McpOAuthOptions) {
  return {
    resourceMetadata: { resource, authorization_servers: [issuer], scopes_supported: [...scopes] },
    serverMetadata: {
      issuer,
      authorization_endpoint: authorizationEndpoint,
      token_endpoint: tokenEndpoint,
      registration_endpoint: registrationEndpoint,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      token_endpoint_auth_methods_supported: [...methods],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [...scopes],
      authorization_response_iss_parameter_supported: true,
    },
  };
}

// OAuth 2.1 draft 13 §§3.1–3.2: ignore extensions, reject duplicate OAuth fields
// and treat a single empty value as absent. Only the request snapshot is changed.
const requestFields = [
  "client_id",
  "client_secret",
  "resource",
  "scope",
  "redirect_uri",
  "response_type",
  "state",
  "code_challenge",
  "code_challenge_method",
  "grant_type",
  "code",
  "code_verifier",
  "refresh_token",
];

function prepareRequest(params: URLSearchParams, resource: string) {
  for (const name of requestFields) {
    const values = params.getAll(name);
    if (values.length > 1) return { error: "invalid_request" } as const;
    if (values[0] === "") params.delete(name);
  }
  // One protected resource per store (MCP Authorization, Resource Parameter Implementation).
  if (params.get("resource") !== resource) return { error: "invalid_target" } as const;
  return null;
}

async function inspect(tx: OAuthTransaction, params: URLSearchParams, config: McpOAuthOptions) {
  const error = prepareRequest(params, config.resource);
  if (error) return error;
  const client = await tx.client(params.get("client_id") ?? "");
  // OAuth 2.1 draft 13 §4.1.1 makes the parameter optional for exactly one registered URI.
  const uri = params.get("redirect_uri") ?? (client?.redirectUris.length === 1 ? client.redirectUris[0] : undefined);
  if (!client || !allowed(uri, config.redirectUris) || !client.redirectUris.some((registered) => matches(registered, uri)))
    return { error: "invalid_request" } as const;
  if (!params.has("response_type")) return { error: "invalid_request" } as const;
  if (params.get("response_type") !== "code") return { error: "unsupported_response_type" } as const;
  const challenge = params.get("code_challenge") ?? "";
  if (params.get("code_challenge_method") !== "S256" || !/^[\w-]{43}$/.test(challenge)) return { error: "invalid_request" } as const;
  const requested = scopes(params.get("scope") ?? (client.scopes.length === 1 ? client.scopes[0] : undefined), client.scopes);
  if (!requested?.every((s) => config.scopes.includes(s))) return { error: "invalid_scope" } as const;
  return { clientId: client.id, clientName: client.name, redirectUri: uri, scopes: requested, challenge };
}

async function decide(tx: OAuthTransaction, params: URLSearchParams, config: McpOAuthOptions, consent: Consent | null) {
  const checked = await inspect(tx, params, config);
  if (checked.error) return checked;
  const response = new URLSearchParams();
  // RFC 9207 §2: both success and denial identify the issuer.
  response.set("iss", config.issuer);
  const state = params.get("state");
  if (state !== null) response.set("state", state);
  if (consent === null) response.set("error", "access_denied");
  else {
    if (!consent.subject || !consent.scopes.length || !consent.scopes.every((s) => checked.scopes.includes(s))) return { error: "invalid_scope" } as const;
    const code = random();
    await tx.saveGrant({
      codeHash: digest(code),
      clientId: checked.clientId,
      subject: consent.subject,
      resource: config.resource,
      scopes: [...new Set(consent.scopes)],
      redirectUri: checked.redirectUri,
      challenge: checked.challenge,
      codeExpiresAt: Date.now() + 60_000,
    });
    response.set("code", code);
  }
  // OAuth 2.1 draft 13 §2.3: retain the original query without re-encoding it.
  const url = new URL(checked.redirectUri);
  // RFC 3986 Appendix A allows apostrophes in a query. URL escapes them even in valid URIs.
  const query = checked.redirectUri.match(/^[^?]*(\?(?:[\w.~!$&'()*+,;=:@/?-]|%[a-fA-F0-9]{2})+)$/)?.[1] ?? url.search;
  url.search = "";
  return { redirect: `${url.href}${query}${query ? "&" : "?"}${response}` };
}

/** The app authenticates the person and binds their consent to the inspected request. */
export function createMcpOAuth(options: McpOAuthOptions) {
  const { transaction, maxUnusedClients: limit = 50 } = options;
  validate(options, limit);
  const config = { ...options, scopes: [...options.scopes], redirectUris: [...options.redirectUris] };
  return {
    ...metadata(config),
    register: (body: unknown) => register(transaction, body, config.redirectUris, config.scopes, limit),
    inspect: (params: URLSearchParams) => {
      const query = new URLSearchParams(params);
      return transaction((tx) => inspect(tx, query, config));
    },
    authorize: (params: URLSearchParams, consent: Consent | null) => {
      const query = new URLSearchParams(params);
      const decision = consent && { subject: consent.subject, scopes: [...consent.scopes] };
      return transaction((tx) => decide(tx, query, config, decision));
    },
    token: async (params: URLSearchParams, authorization: string | null = null) => {
      const form = new URLSearchParams(params);
      const error = prepareRequest(form, config.resource);
      if (error) return error;
      return transaction((tx) => redeem(tx, form, authorization, config.scopes));
    },
  };
}
