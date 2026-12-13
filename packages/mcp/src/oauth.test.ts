import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createMcpOAuth } from "./oauth.ts";
import { memoryStore } from "./testing/oauth-store.ts";

const issuer = "https://app.example";
const resource = `${issuer}/mcp`;
const redirect = "https://client.example/callback";
// Independent vector from RFC 7636, Appendix B.
const verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
const challenge = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

function ok<T extends object>(result: T): Exclude<T, { error: string }> {
  if ("error" in result) throw new Error(String(result.error));
  return result as Exclude<T, { error: string }>;
}

function example({ store = memoryStore(), scopes = ["read", "write"], redirectUris = [redirect] } = {}) {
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

afterEach(() => {
  vi.useRealTimers();
});

describe("MCP OAuth", () => {
  it("discovers, registers, authorizes, exchanges with PKCE S256 and rotates using only hashes in storage", async () => {
    const { oauth, register, approve, form, refresh, query, read, active } = example();
    expect(oauth.resourceMetadata).toMatchObject({ resource, authorization_servers: [issuer] });
    expect(oauth.serverMetadata).toMatchObject({
      issuer,
      code_challenge_methods_supported: ["S256"],
      registration_endpoint: `${issuer}/register`,
      token_endpoint: `${issuer}/token`,
      authorization_endpoint: `${issuer}/consent`,
    });
    const client = await register();
    expect(await oauth.inspect(query(client))).toMatchObject({ clientName: "Example", redirectUri: redirect, scopes: ["read"] });
    const code = await approve(client);
    const first = ok(await oauth.token(form(client, code)));
    expect(first).toMatchObject({ token_type: "Bearer", scope: "read", expires_in: 3600 });
    expect(active(first.access_token)).toBe(true);
    const second = ok(await refresh(client, first.refresh_token!));
    expect(active(first.access_token)).toBe(false);
    expect(active(second.access_token)).toBe(true);
    expect(second.refresh_token!).not.toBe(first.refresh_token!);
    const grant = read().grants.get(hash(code))!;
    expect(grant.tokens?.refreshHash).toBe(hash(second.refresh_token!));
    for (const secret of [code, first.access_token, first.refresh_token, second.access_token, second.refresh_token, verifier])
      expect(JSON.stringify(grant)).not.toContain(secret);
  });

  it("Angriff: reusing the code revokes only its own grant even after rotation and code expiry", async () => {
    vi.useFakeTimers();
    const { oauth, register, approve, form, refresh, active } = example();
    const client = await register();
    const params = form(client, await approve(client));
    const first = ok(await oauth.token(params));
    const rotated = ok(await refresh(client, first.refresh_token!));
    const other = ok(await oauth.token(form(client, await approve(client))));
    vi.advanceTimersByTime(61_000);
    expect(await oauth.token(params)).toEqual({ error: "invalid_grant" });
    expect(active(rotated.access_token)).toBe(false);
    expect(await refresh(client, rotated.refresh_token!)).toEqual({ error: "invalid_grant" });
    expect(active(other.access_token)).toBe(true);
  });

  it("Angriff: a spent refresh token two generations back revokes the latest one", async () => {
    const { oauth, register, approve, form, refresh, active } = example();
    const client = await register();
    const first = ok(await oauth.token(form(client, await approve(client))));
    const second = ok(await refresh(client, first.refresh_token!));
    const third = ok(await refresh(client, second.refresh_token!));
    expect(await refresh(client, first.refresh_token!)).toEqual({ error: "invalid_grant" });
    expect(active(third.access_token)).toBe(false);
    expect(await refresh(client, third.refresh_token!)).toEqual({ error: "invalid_grant" });
  });

  it.each(["code", "refresh"])("Angriff: concurrent %s requests issue once and revoke immediately without grace", async (kind) => {
    const { oauth, register, approve, form, refresh, active } = example();
    const client = await register();
    const params = form(client, await approve(client));
    const rt = kind === "refresh" ? ok(await oauth.token(params)).refresh_token : null;
    const run = () => (rt ? refresh(client, rt) : oauth.token(params));
    const results = await Promise.all([run(), run()]);
    expect(results.filter((r) => "error" in r)).toEqual([{ error: "invalid_grant" }]);
    const winner = ok(results.find((r) => "access_token" in r)!);
    expect(active(winner.access_token)).toBe(false);
    expect(await refresh(client, winner.refresh_token!)).toEqual({ error: "invalid_grant" });
  });

  it("Angriff: parallel registrations evict the oldest unused client and preserve connections", async () => {
    const { register, oauth, form, approve, refresh, read } = example();
    const client = await register();
    const first = ok(await oauth.token(form(client, await approve(client))));
    const ids = await Promise.all(Array.from({ length: 8 }, () => register()));
    expect([...read().clients.keys()]).toEqual([client, ...ids.slice(-2)]);
    expect(await refresh(client, first.refresh_token!)).toHaveProperty("access_token");
  });
});

describe("Client and consent boundaries", () => {
  it.each([
    `${redirect}/other`,
    `${redirect}?extra`,
    `${redirect}#`,
    "http://client.example/callback",
    "https://user@client.example/callback",
    "http://localhost.example:4356/cb",
    "http://127.1:765/cb",
    "http://127.0.0.1:555/cb#fragment",
    "http://user@127.0.0.1/cb",
    "http://[::1]:4000/cb?code=fake",
  ])("Angriff: an unlisted redirect URI %s", async (uri) => {
    const { oauth } = example();
    expect(await oauth.register({ redirect_uris: [redirect, uri] })).toEqual({ error: "invalid_redirect_uri" });
  });

  it.each(["127.0.0.1", "[::1]"])("allows only the port to change on loopback IP %s", async (host) => {
    const { oauth, register, approve, query, form } = example();
    const base = `http://${host}`;
    const client = await register(`${base}:1234/cb?a=b`);
    const uri = `${base}:4321/cb?a=b`;
    for (const bad of [`${base}:4321/wrong?a=b`, `${base}:4321/cb?a=c`, `${base}:4321/x/../cb?a=b`, "http://localhost:4321/cb?a=b", `${uri}#`])
      expect(await oauth.inspect(query(client, bad))).toHaveProperty("error");
    const code = await approve(client, uri);
    const exchange = form(client, code);
    exchange.set("redirect_uri", `${base}:1234/cb?a=b`);
    expect(await oauth.token(exchange)).toEqual({ error: "invalid_grant" });
    const valid = form(client, await approve(client, uri));
    valid.set("redirect_uri", uri);
    expect(await oauth.token(valid)).toHaveProperty("access_token");
  });

  it("Angriff: localhost changes its port or an unregistered HTTPS path is substituted at consent", async () => {
    const { oauth, register, query } = example();
    const local = await register("http://localhost:8080/cb");
    expect(await oauth.inspect(query(local, "http://localhost:8081/cb"))).toHaveProperty("error");
    const client = await register();
    expect(await oauth.authorize(query(client, `${redirect}/more`), { subject: "owner", scopes: ["read"] })).toHaveProperty("error");
  });

  it("Angriff: a previously registered HTTPS callback is no longer allowed at consent", async () => {
    const store = memoryStore();
    const { register, query } = example({ store });
    const params = query(await register());
    const { oauth } = example({ store, redirectUris: [] });
    expect(await oauth.authorize(params, { subject: "owner", scopes: ["read"] })).toEqual({ error: "invalid_request" });
    expect(store.read().grants.size).toBe(0);
  });

  it("Angriff: wrong PKCE method, challenge, client, verifier or expired code", async () => {
    vi.useFakeTimers();
    const { oauth, register, approve, form, query } = example();
    const client = await register();
    for (const [key, value] of [
      ["code_challenge_method", "plain"],
      ["code_challenge", "x"],
      ["response_type", "token"],
    ] as const) {
      const params = query(client);
      params.set(key, value);
      expect(await oauth.inspect(params)).toHaveProperty("error");
    }
    const code = await approve(client);
    expect(await oauth.token(form(await register(), code))).toEqual({ error: "invalid_grant" });
    const wrong = form(client, code);
    wrong.set("code_verifier", "a".repeat(43));
    expect(await oauth.token(wrong)).toEqual({ error: "invalid_grant" });
    const expiring = await approve(client);
    vi.advanceTimersByTime(60_000);
    expect(await oauth.token(form(client, expiring))).toEqual({ error: "invalid_grant" });
  });

  it("Angriff: denied consent or more rights than requested", async () => {
    const { oauth, register, query, read } = example();
    const params = query(await register());
    const denied = ok(await oauth.authorize(params, null));
    expect(Object.fromEntries(new URL(denied.redirect).searchParams)).toEqual({ error: "access_denied", state: "a&b", iss: issuer });
    expect(await oauth.authorize(params, { subject: "owner", scopes: ["write"] })).toEqual({ error: "invalid_scope" });
    params.set("scope", "admin");
    expect(await oauth.inspect(params)).toEqual({ error: "invalid_scope" });
    expect(read().grants.size).toBe(0);
  });

  it("Angriff: missing, repeated or foreign resource and repeated OAuth fields", async () => {
    const { oauth, register, query, form, approve } = example();
    const client = await register();
    const code = await approve(client);
    for (const action of ["remove", "repeat", "replace"]) {
      const auth = query(client);
      const exchange = form(client, code);
      for (const params of [auth, exchange]) {
        if (action === "remove") params.delete("resource");
        if (action === "repeat") params.append("resource", resource);
        if (action === "replace") params.set("resource", `${issuer}/other`);
      }
      expect(await oauth.inspect(auth)).toHaveProperty("error");
      expect(await oauth.token(exchange)).toHaveProperty("error");
    }
    const repeated = form(client, code);
    repeated.append("code", "second");
    expect(await oauth.token(repeated)).toEqual({ error: "invalid_request" });
  });

  it("Angriff: refreshing after expiry, for another client or with more rights", async () => {
    vi.useFakeTimers();
    const { oauth, register, approve, form, refresh } = example();
    const client = await register();
    const { refresh_token } = ok(await oauth.token(form(client, await approve(client))));
    expect(await refresh(await register(), refresh_token!)).toEqual({ error: "invalid_grant" });
    expect(
      await oauth.token(new URLSearchParams({ resource, client_id: client, refresh_token: refresh_token!, grant_type: "refresh_token", scope: "write" })),
    ).toEqual({
      error: "invalid_scope",
    });
    vi.advanceTimersByTime(30 * 86_400_000);
    expect(await refresh(client, refresh_token!)).toEqual({ error: "invalid_grant" });
  });

  it.each(["server", "client"])("Angriff: a scope removed by the %s is still issued on exchange or rotation", async (source) => {
    const store = memoryStore();
    const { oauth, register, form, approve } = example({ store });
    const client = await register();
    const tokens = ok(await oauth.token(form(client, await approve(client))));
    const pending = form(client, await approve(client));

    if (source === "client") store.read().clients.get(client)!.scopes = ["write"];
    const current = example(source === "server" ? { store, scopes: ["write"] } : { store });
    expect(await current.oauth.token(pending)).toEqual({ error: "invalid_grant" });
    expect(await current.refresh(client, tokens.refresh_token!)).toEqual({ error: "invalid_grant" });
  });

  it.each(["client_secret_basic", "client_secret_post"])("Angriff: missing, incorrect or mixed %s credentials", async (method) => {
    const { oauth, approve, form, read } = example();
    const registered = ok(
      await oauth.register({ redirect_uris: [redirect], ...(method === "client_secret_post" ? { token_endpoint_auth_method: method } : {}) }),
    );
    const { client_id, client_secret } = registered;
    expect(registered.token_endpoint_auth_method).toBe(method);
    expect(read().clients.get(client_id)?.secretHash).toBe(hash(client_secret!));
    const params = form(client_id, await approve(client_id));
    expect(await oauth.token(params)).toEqual({ error: "invalid_client" });
    const basic = `Basic ${Buffer.from(`${client_id}:${client_secret}`).toString("base64")}`;
    params.set("client_secret", client_secret!);
    expect(await oauth.token(params, basic)).toEqual({ error: "invalid_client" });
    if (method === "client_secret_post") {
      params.set("client_secret", "wrong");
      expect(await oauth.token(params)).toEqual({ error: "invalid_client" });
      params.set("client_secret", client_secret!);
      expect(await oauth.token(params)).toHaveProperty("access_token");
    } else {
      params.delete("client_id");
      params.delete("client_secret");
      expect(await oauth.token(params, "Basic !!!")).toEqual({ error: "invalid_client" });
      expect(await oauth.token(params, basic)).toHaveProperty("access_token");
    }
  });
});

it("Angriff: a failed PKCE exchange leaves the code available for a second attempt", async () => {
  const { oauth, register, approve, form } = example();
  const client = await register();
  const code = await approve(client);
  const wrong = form(client, code);
  wrong.set("code_verifier", "a".repeat(43));
  expect(await oauth.token(wrong)).toEqual({ error: "invalid_grant" });
  expect(await oauth.token(form(client, code))).toEqual({ error: "invalid_grant" });
});

it("Angriff: changing pending request parameters after submitting consent", async () => {
  const { oauth, register, query, read } = example();
  const client = await register();
  const other = await register();
  const params = query(client);
  const pending = oauth.authorize(params, { subject: "owner", scopes: ["read"] });
  params.set("client_id", other);
  const code = new URL(ok(await pending).redirect).searchParams.get("code")!;
  expect(read().grants.get(hash(code))?.clientId).toBe(client);
});

it("Angriff: malformed registration cannot evict legitimate clients or request unsupported grants", async () => {
  const { oauth, register, read } = example();
  const ids = [await register(), await register()];
  for (const body of [
    null,
    {},
    { grant_types: ["client_credentials"], redirect_uris: [redirect] },
    { redirect_uris: [redirect], token_endpoint_auth_method: "private_key_jwt" },
    { redirect_uris: [redirect], scope: "admin" },
  ]) {
    expect(await oauth.register(body)).toHaveProperty("error");
  }
  expect([...read().clients.keys()]).toEqual(ids);
});

it("issues only the requested grant type and approved subset of scopes", async () => {
  const { oauth, form, query } = example();
  const { client_id } = ok(await oauth.register({ redirect_uris: [redirect], token_endpoint_auth_method: "none" }));
  const params = query(client_id);
  params.set("scope", "read write");
  const code = new URL(ok(await oauth.authorize(params, { subject: "owner", scopes: ["read"] })).redirect).searchParams.get("code")!;
  const result = ok(await oauth.token(form(client_id, code)));
  expect(result.scope).toBe("read");
  expect(result).not.toHaveProperty("refresh_token");
});

it.each(["code_verifier", "redirect_uri"])("Angriff: an invalid %s on a used code revokes a legitimate connection", async (field) => {
  const { oauth, register, approve, form, refresh, active } = example();
  const client = await register();
  const params = form(client, await approve(client));
  const tokens = ok(await oauth.token(params));
  params.set(field, field === "code_verifier" ? "z".repeat(43) : `${redirect}/other`);
  expect(await oauth.token(params)).toEqual({ error: "invalid_grant" });
  expect(active(tokens.access_token)).toBe(true);
  expect(await refresh(client, tokens.refresh_token!)).toHaveProperty("access_token");
});

it("defaults to the only registered redirect URI and accepts an OAuth 2.1 exchange without it", async () => {
  const { oauth, register, query, form } = example();
  const client = await register();
  const params = query(client);
  params.delete("redirect_uri");
  expect(await oauth.inspect(params)).toMatchObject({ redirectUri: redirect });
  const result = ok(await oauth.authorize(params, { subject: "owner", scopes: ["read"] }));
  const exchange = form(client, new URL(result.redirect).searchParams.get("code")!);
  exchange.delete("redirect_uri");
  expect(await oauth.token(exchange)).toHaveProperty("access_token");
});

it("Angriff: an ambiguous callback defaults to the first of several registered URIs", async () => {
  const { oauth, query } = example();
  const client = ok(await oauth.register({ redirect_uris: [redirect, "http://127.0.0.1/callback"] }));
  const params = query(client.client_id);
  params.delete("redirect_uri");
  expect(await oauth.inspect(params)).toEqual({ error: "invalid_request" });
});

it("retains the registered callback query string when appending OAuth responses", async () => {
  const { oauth, register, query } = example();
  const uri = "http://127.0.0.1:8080/cb?workspace=John%20Doe&session=~abc";
  const params = query(await register(uri), uri);
  for (const decision of [null, { subject: "owner", scopes: ["read"] }]) {
    const { redirect } = ok(await oauth.authorize(params, decision));
    expect(redirect.slice(0, uri.length + 1)).toBe(`${uri}&`);
  }
});

it("stores the one-hour access and thirty-day inactivity deadlines from the latest rotation", async () => {
  vi.useFakeTimers().setSystemTime(new Date("2026-01-01T10:00:00Z"));
  const { oauth, register, approve, form, refresh, read } = example();
  const client = await register();
  const code = await approve(client);
  const first = ok(await oauth.token(form(client, code)));
  vi.setSystemTime(new Date("2026-01-02T10:00:00Z"));
  ok(await refresh(client, first.refresh_token!));
  expect(read().grants.get(hash(code))?.tokens).toMatchObject({
    accessExpiresAt: Date.parse("2026-01-02T11:00:00Z"),
    expiresAt: Date.parse("2026-02-01T10:00:00Z"),
  });
});
