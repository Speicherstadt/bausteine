import { createHash } from "node:crypto";
import { expect } from "vitest";
import { createMcpOAuth } from "../oauth.ts";
import { memoryStore } from "./oauth-store.ts";

export const issuer = "https://app.example";
export const resource = `${issuer}/mcp`;
export const redirect = "https://client.example/callback";
// Independent vector from RFC 7636, Appendix B.
export const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
export const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(String(result.error));
  return result as Exclude<T, { error: string }>;
}

export function example({ store = memoryStore(), scopes = ["read", "write"], redirectUris = [redirect] } = {}) {
  const { transaction, read } = store;
  const oauth = createMcpOAuth({
    issuer,
    resource,
    authorizationEndpoint: `${issuer}/consent`,
    registrationEndpoint: `${issuer}/register`,
    tokenEndpoint: `${issuer}/token`,
    redirectUris,
    scopes,
    maxUnusedClients: 2,
    transaction,
  });
  const register = async (uri = redirect) =>
    ok(
      await oauth.register({
        client_name: "Example",
        grant_types: ["authorization_code", "refresh_token"],
        redirect_uris: [uri],
        token_endpoint_auth_method: "none",
      }),
    ).client_id;
  const query = (client_id: string, redirect_uri = redirect) =>
    new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri,
      resource,
      scope: "read",
      code_challenge_method: "S256",
      code_challenge: challenge,
      state: "a&b",
    });
  const approve = async (clientId: string, uri = redirect) => {
    const result = ok(await oauth.authorize(query(clientId, uri), { subject: "owner", scopes: ["read"] }));
    const url = new URL(result.redirect);
    expect(url.searchParams.get("state")).toBe("a&b");
    expect(url.searchParams.get("iss")).toBe(issuer);
    return url.searchParams.get("code")!;
  };
  const form = (client_id: string, code: string) =>
    new URLSearchParams({ grant_type: "authorization_code", code, client_id, code_verifier: verifier, redirect_uri: redirect, resource });
  const refresh = (client_id: string, refresh_token: string) =>
    oauth.token(new URLSearchParams({ grant_type: "refresh_token", client_id, refresh_token, resource }));
  const active = (token: string) => [...read().grants.values()].some((g) => g.tokens?.accessHash === hash(token) && !read().revoked.has(g.codeHash));
  return { oauth, register, approve, form, refresh, query, read, active };
}
