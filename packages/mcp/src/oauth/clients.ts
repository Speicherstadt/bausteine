import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { OAuthClient, OAuthStore, OAuthTransaction } from "./store.ts";

export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const random = () => randomBytes(32).toString("base64url");
export const methods = ["none", "client_secret_basic", "client_secret_post"] as const;

export function httpsAddress(value: string): boolean {
  const url = URL.parse(value);
  return value.startsWith("https://") && !!url && url.protocol === "https:" && !url.username && !url.password && !value.includes("#") && !/[\s\\]/.test(value);
}

// Match the raw address. URL parsing alone would silently normalize dot segments,
// alternate numeric addresses and backslashes. RFC 8252 §7.3 allows only a port change.
const loopback = /^http:\/\/(127\.0\.0\.1|\[::1\]|localhost)(?::[0-9]+)?((?:\/|\?).*)?$/;

function localAddress(value: string) {
  if (/[\s\\#]/.test(value) || !URL.canParse(value)) return null;
  return loopback.exec(value);
}

export function matches(registered: string, requested: string): boolean {
  if (registered === requested) return true;
  const a = localAddress(registered);
  const b = localAddress(requested);
  return !!a && !!b && a[1] !== "localhost" && a[1] === b[1] && a[2] === b[2];
}

export function allowed(value: unknown, redirects: readonly string[]): value is string {
  if (typeof value !== "string" || value.length > 2048 || !(redirects.includes(value) || localAddress(value))) return false;
  const query = new URL(value).searchParams;
  return !["code", "state", "iss", "error"].some((key) => query.has(key));
}

export function scopes(value: unknown, available: readonly string[]) {
  if (typeof value !== "string") return null;
  const list = value.split(" ");
  return list.every((s) => available.includes(s)) ? [...new Set(list)] : null;
}

function subset(value: unknown, allowedValues: string[], required: string): value is string[] {
  return Array.isArray(value) && value.includes(required) && value.every((v) => allowedValues.includes(v));
}

// RFC 7591 §2: the defaults are client_secret_basic and authorization_code alone.
function parseClient(body: unknown, redirects: readonly string[], supported: readonly string[]) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const {
    client_name: name = "OAuth client",
    redirect_uris: uris,
    token_endpoint_auth_method: method = "client_secret_basic",
    grant_types: grants = ["authorization_code"],
    response_types: types = ["code"],
    scope,
  } = body as Record<string, unknown>;
  if (typeof name !== "string" || name.length > 200 || (method !== "none" && method !== "client_secret_basic" && method !== "client_secret_post")) return null;
  if (!subset(grants, ["authorization_code", "refresh_token"], "authorization_code") || !subset(types, ["code"], "code")) return null;
  const rights = scope === undefined ? [...supported] : scopes(scope, supported);
  if (!rights) return null;
  if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every((uri) => allowed(uri, redirects)))
    return { error: "invalid_redirect_uri" } as const;
  const secret = method === "none" ? null : random();
  const client: OAuthClient = {
    id: random(),
    name,
    redirectUris: [...uris],
    method,
    scopes: rights,
    refresh: grants.includes("refresh_token"),
    secretHash: secret && digest(secret),
    createdAt: Date.now(),
  };
  return { client, secret };
}

export async function register(transaction: OAuthStore, body: unknown, redirects: readonly string[], supported: readonly string[], limit: number) {
  const parsed = parseClient(body, redirects, supported);
  if (!parsed) return { error: "invalid_client_metadata" } as const;
  if (parsed.error) return parsed;
  const { client, secret } = parsed;
  await transaction(async (tx) => {
    const unused = await tx.unusedClients();
    for (const id of unused.slice(0, Math.max(0, unused.length - limit + 1))) await tx.removeClient(id);
    await tx.addClient(client);
  });
  return {
    client_id: client.id,
    client_name: client.name,
    client_id_issued_at: Math.floor(client.createdAt / 1000),
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    redirect_uris: [...client.redirectUris],
    token_endpoint_auth_method: client.method,
    grant_types: client.refresh ? ["authorization_code", "refresh_token"] : ["authorization_code"],
    response_types: ["code"],
    scope: client.scopes.join(" "),
  };
}

function credentials(form: URLSearchParams, header: string | null) {
  const id = form.get("client_id");
  const secret = form.get("client_secret");
  if (header === null) return { id, secret, method: secret === null ? "none" : "client_secret_post" };
  if (secret !== null) return null;
  const basic = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header);
  if (!basic) return null;
  // RFC 6749 §2.3.1: decode the two form-encoded fields separately. Our base64url credentials need no escaping.
  const decoded = Buffer.from(basic[1]!, "base64").toString("utf8");
  const colon = decoded.indexOf(":");
  if (colon <= 0) return null;
  try {
    const clientId = decodeURIComponent(decoded.slice(0, colon));
    if (id !== null && id !== clientId) return null;
    return { id: clientId, secret: decodeURIComponent(decoded.slice(colon + 1)), method: "client_secret_basic" };
  } catch {
    return null;
  }
}

export async function authenticate(tx: OAuthTransaction, form: URLSearchParams, header: string | null) {
  const input = credentials(form, header);
  if (!input?.id) return null;
  const client = await tx.client(input.id);
  if (!client || client.method !== input.method) return null;
  if (client.method === "none") return client;
  if (!input.secret || !client.secretHash) return null;
  return timingSafeEqual(Buffer.from(client.secretHash), Buffer.from(digest(input.secret))) ? client : null;
}
