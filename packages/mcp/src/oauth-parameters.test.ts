import { expect, it } from "vitest";
import { createMcpOAuth } from "./oauth.ts";
import { memoryStore } from "./testing/oauth-store.ts";
import { example, issuer, ok, redirect, resource } from "./testing/oauth-example.ts";

// OAuth 2.1 draft 13 §§3.1–3.2: an empty value is absent, unrecognized parameters are ignored.
it("omits empty optional parameters at approval, exchange and rotation", async () => {
  const { oauth, query, register, form } = example({ scopes: ["read"] });
  const client = await register();
  const auth = query(client, "");
  auth.set("scope", "");
  auth.set("state", "");
  expect(await oauth.inspect(auth)).toMatchObject({ redirectUri: redirect, scopes: ["read"] });
  const decision = ok(await oauth.authorize(auth, { subject: "owner", scopes: ["read"] }));
  const result = new URL(decision.redirect);
  expect(result.searchParams.get("iss")).toBe(issuer);
  expect(result.searchParams.has("state")).toBe(false);
  const exchange = form(client, result.searchParams.get("code")!);
  exchange.set("redirect_uri", "");
  exchange.set("client_secret", "");
  const tokens = ok(await oauth.token(exchange));
  const refresh = new URLSearchParams({ client_id: client, grant_type: "refresh_token", resource, refresh_token: tokens.refresh_token!, scope: "" });
  expect(await oauth.token(refresh)).toHaveProperty("access_token");
});

it("ignores repeated extension fields on the authorization and token endpoints", async () => {
  const { oauth, query, register, form } = example();
  const client = await register();
  const auth = query(client);
  const extension = (params: URLSearchParams) => {
    params.append("example_hint", "a");
    params.append("example_hint", "b");
  };
  extension(auth);
  const decision = ok(await oauth.authorize(auth, { subject: "owner", scopes: ["read"] }));
  const exchange = form(client, new URL(decision.redirect).searchParams.get("code")!);
  extension(exchange);
  expect(await oauth.token(exchange)).toHaveProperty("access_token");
});

it("Angriff: an empty value hides a duplicate recognized field", async () => {
  const { oauth, query, register, form, approve } = example();
  const client = await register();
  const auth = query(client);
  auth.append("redirect_uri", "");
  expect(await oauth.inspect(auth)).toEqual({ error: "invalid_request" });
  const exchange = form(client, await approve(client));
  exchange.append("code_verifier", "");
  expect(await oauth.token(exchange)).toEqual({ error: "invalid_request" });
});

it.each([
  { issuer: "http://app.example" },
  { issuer: "https://app.example?tenant=1" },
  { resource: "http://app.example/mcp" },
  { tokenEndpoint: "http://app.example/token" },
  { authorizationEndpoint: "http://app.example/consent" },
  { registrationEndpoint: "http://app.example/register" },
  { redirectUris: ["http://client.example/callback"] },
  { redirectUris: [`${redirect}?state=fixed`] },
  { scopes: [] },
  { scopes: ["read write"] },
  { maxUnusedClients: 0 },
  { maxUnusedClients: 1.5 },
])("Angriff: invalid OAuth configuration %j", (override) => {
  const config = {
    issuer,
    resource,
    authorizationEndpoint: `${issuer}/consent`,
    registrationEndpoint: `${issuer}/register`,
    tokenEndpoint: `${issuer}/token`,
    redirectUris: [redirect],
    scopes: ["read"],
    transaction: memoryStore().transaction,
  };
  expect(() => createMcpOAuth({ ...config, ...override })).toThrow(TypeError);
});

it("Angriff: the client_id in the form contradicts Basic authentication", async () => {
  const { oauth, approve, form, register } = example();
  const { client_id, client_secret } = ok(await oauth.register({ redirect_uris: [redirect] }));
  const basic = `Basic ${Buffer.from(`${client_id}:${client_secret}`).toString("base64")}`;
  const exchange = form(await register(), await approve(client_id));
  expect(await oauth.token(exchange, basic)).toEqual({ error: "invalid_client" });
  exchange.set("client_id", client_id);
  expect(await oauth.token(exchange, basic)).toHaveProperty("access_token");
});

// RFC 8414 §2 and RFC 7591 §3.2.1: discovery lists server capabilities, registration returns the client's metadata.
it("advertises all supported token authentication methods and grants", () => {
  const { oauth } = example({ scopes: ["files:read"] });
  expect(oauth.resourceMetadata.scopes_supported).toEqual(["files:read"]);
  expect(oauth.serverMetadata).toMatchObject({
    issuer,
    scopes_supported: ["files:read"],
    response_types_supported: ["code"],
    grant_types_supported: expect.arrayContaining(["authorization_code", "refresh_token"]),
    token_endpoint_auth_methods_supported: expect.arrayContaining(["none", "client_secret_basic", "client_secret_post"]),
    authorization_response_iss_parameter_supported: true,
  });
});

it("reports the registered client's grants, callback and scope, including opt-in refresh", async () => {
  const { oauth } = example();
  const client = { redirect_uris: [redirect], token_endpoint_auth_method: "none", scope: "write" };
  const initial = ok(await oauth.register(client));
  expect(initial).toMatchObject({ ...client, grant_types: ["authorization_code"], response_types: ["code"] });
  expect(initial).not.toHaveProperty("client_secret");
  const renewable = ok(await oauth.register({ ...client, grant_types: ["authorization_code", "refresh_token"] }));
  expect(renewable.grant_types).toEqual(expect.arrayContaining(["authorization_code", "refresh_token"]));
});

// OAuth 2.1 draft 13 §§3.2.4 and 4.1.2.1 distinguish missing parameters from unsupported values and invalid grants.
it("distinguishes missing and unsupported response and grant types", async () => {
  const { oauth, register, query, form, approve } = example();
  const client = await register();
  const auth = query(client);
  const exchange = form(client, await approve(client));
  auth.set("response_type", "token");
  exchange.set("grant_type", "password");
  expect(await oauth.inspect(auth)).toEqual({ error: "unsupported_response_type" });
  expect(await oauth.token(exchange)).toEqual({ error: "unsupported_grant_type" });
  auth.delete("response_type");
  exchange.set("grant_type", "");
  expect.soft(await oauth.inspect(auth)).toEqual({ error: "invalid_request" });
  expect(await oauth.token(exchange)).toEqual({ error: "invalid_request" });
});

it.each(["code", "code_verifier"])("reports a missing %s as an incomplete exchange", async (field) => {
  const { oauth, register, form, approve } = example();
  const client = await register();
  const code = await approve(client);
  const exchange = form(client, code);
  exchange.delete(field);
  expect(await oauth.token(exchange)).toEqual({ error: "invalid_request" });
  // Missing PKCE proof still consumes an unused code, like any other failed proof.
  if (field === "code_verifier") expect(await oauth.token(form(client, code))).toEqual({ error: "invalid_grant" });
});

it("distinguishes a missing refresh token from an invalid one", async () => {
  const { register, refresh } = example();
  const client = await register();
  expect(await refresh(client, "unknown")).toEqual({ error: "invalid_grant" });
  expect(await refresh(client, "")).toEqual({ error: "invalid_request" });
});

it.each(["unknown", "spent"])("reports a missing PKCE verifier when the code is %s and preserves active tokens", async (kind) => {
  const { oauth, register, form, approve, active } = example();
  const client = await register();
  const code = await approve(client);
  const tokens = ok(await oauth.token(form(client, code)));
  const exchange = form(client, kind === "spent" ? code : "unknown");
  exchange.delete("code_verifier");
  expect(await oauth.token(exchange)).toEqual({ error: "invalid_request" });
  expect(active(tokens.access_token)).toBe(true);
});
