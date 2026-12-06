import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it, vi } from "vitest";
import { withBaseline, withoutProviderTokens } from "./baseline.ts";

const URL_ = "http://localhost:3000";
const HEADER = "x-app-client-ip";

/** Better Auth keeps rate limits in memory across instances: each test gets its own IP */
let subnet = 0;
let clientIp = "203.0.113.7";

/** Real Better Auth in memory; the app asks for a weaker password policy and brings its own hooks */
function createAuth(appHooks: Parameters<typeof betterAuth>[0]["databaseHooks"] = {}) {
  clientIp = `203.0.${++subnet}.7`;
  const db: { user: unknown[]; session: unknown[]; account: unknown[]; verification: unknown[]; rateLimit: unknown[] } = {
    user: [],
    session: [],
    account: [],
    verification: [],
    rateLimit: [],
  };
  const auth = betterAuth(
    withBaseline(
      {
        baseURL: URL_,
        secret: "x".repeat(32),
        database: memoryAdapter(db),
        emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 500 },
        databaseHooks: appHooks,
      },
      { clientIpHeader: HEADER },
    ),
  );
  return { auth, db };
}

const request = (path: string, { ip = clientIp, body, headers = {} }: { ip?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  new Request(`${URL_}/api/auth${path}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { origin: URL_, "content-type": "application/json", [HEADER]: ip, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const signUp = (password: string, email = "a@example.de") => request("/sign-up/email", { body: { email, password, name: "A" } });

describe("Better Auth security baseline", () => {
  it("enforces 12 to 128 characters even when the app allows less or more", async () => {
    const { auth } = createAuth();
    expect((await auth.handler(signUp("elevenchars"))).status).toBe(400);
    expect((await auth.handler(signUp("x".repeat(129)))).status).toBe(400);
    expect((await auth.handler(signUp("twelve-chars"))).status).toBe(200);
  });

  it("Angriff: name and email cannot be changed through Better Auth", async () => {
    const { auth } = createAuth();
    expect((await auth.handler(request("/update-user", { body: { name: "Mallory" } }))).status).toBe(404);
    expect((await auth.handler(request("/change-email", { body: { newEmail: "m@example.de" } }))).status).toBe(404);
  });

  it("Angriff: varying X-Forwarded-For per request does not bypass the rate limit", async () => {
    const { auth } = createAuth();
    const statuses = [];
    for (let i = 0; i < 21; i++) {
      statuses.push((await auth.handler(request("/get-session", { headers: { "x-forwarded-for": `198.51.100.${i}` } }))).status);
    }
    expect(statuses.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(statuses[20]).toBe(429);
    // A different verified address has its own counter
    expect((await auth.handler(request("/get-session", { ip: "198.51.100.200" }))).status).toBe(200);
  });

  it("Angriff: at most 5 two-factor codes per minute", async () => {
    const { auth } = createAuth();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await auth.handler(request("/two-factor/verify-totp", { body: { code: "000000" } }))).status);
    expect(statuses[5]).toBe(429);
    expect(statuses.slice(0, 5)).not.toContain(429);
  });

  it("does not store provider tokens while running the app's hooks first", async () => {
    const appHook = vi.fn(async (account: Record<string, unknown>) => ({ data: { ...account, scope: "openid" } }));
    const { auth, db } = createAuth({ account: { create: { before: appHook } } });
    expect((await auth.handler(signUp("twelve-chars"))).status).toBe(200);
    const ctx = await auth.$context;
    const userId = (db.user[0] as { id: string }).id;
    await ctx.internalAdapter.createAccount({
      userId,
      providerId: "oidc",
      accountId: "sub-1",
      accessToken: "secret",
      refreshToken: "secret",
      idToken: "secret",
    });
    const stored = db.account.find((a) => (a as { providerId: string }).providerId === "oidc") as Record<string, unknown>;
    expect(appHook).toHaveBeenCalled();
    expect(stored).toMatchObject({ scope: "openid", accessToken: null, refreshToken: null, idToken: null });
  });

  it("preserves a rejection returned by the app's hook", async () => {
    const { auth, db } = createAuth({ account: { create: { before: async (a) => (a.providerId === "oidc" ? false : undefined) } } });
    expect((await auth.handler(signUp("twelve-chars"))).status).toBe(200);
    const ctx = await auth.$context;
    await ctx.internalAdapter.createAccount({ userId: (db.user[0] as { id: string }).id, providerId: "oidc", accountId: "sub-1" });
    expect(db.account.map((a) => (a as { providerId: string }).providerId)).toEqual(["credential"]);
  });

  it("keeps the rest of the app's configuration intact", () => {
    const options = withBaseline(
      {
        appName: "App",
        disabledPaths: ["/sign-in/social"],
        rateLimit: { storage: "database", max: 10, customRules: { "/sign-in/email": { window: 60, max: 3 } } },
        account: { accountLinking: { enabled: true, trustedProviders: ["oidc"], disableImplicitLinking: false } },
        logger: { level: "error", log: () => {} },
      },
      { clientIpHeader: HEADER, rateLimit: false },
    );
    expect(options.appName).toBe("App");
    expect(options.disabledPaths).toEqual(["/sign-in/social", "/update-user", "/change-email"]);
    expect(options.rateLimit).toMatchObject({ enabled: false, storage: "database", window: 60, max: 10 });
    expect(options.rateLimit?.customRules?.["/sign-in/email"]).toEqual({ window: 60, max: 3 });
    expect(options.account?.accountLinking).toEqual({ enabled: true, trustedProviders: ["oidc"], disableImplicitLinking: true });
    expect(options.account?.storeAccountCookie).toBe(false);
    expect(options.advanced?.ipAddress?.ipAddressHeaders).toEqual([HEADER]);
    expect(options.emailAndPassword).toBeUndefined();
  });

  it("logs only the first line of a message", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    withBaseline({}, { clientIpHeader: HEADER }).logger?.log?.("error", "Error\nparams: [secret]");
    expect(error).toHaveBeenCalledWith("Better Auth: Error");
    error.mockRestore();
  });

  it("clears token expiry timestamps too", () => {
    expect(withoutProviderTokens({ id: "1", accessTokenExpiresAt: new Date() })).toMatchObject({
      id: "1",
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    });
  });
});
