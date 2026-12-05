import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { describe, expect, it, vi } from "vitest";
import { mitGrundlage, ohneAnbieterTokens } from "./grundlage.ts";

const URL_ = "http://localhost:3000";
const HEADER = "x-app-client-ip";

/** Better Auth zählt im Speicher über alle Instanzen hinweg: jeder Test bekommt seine eigene Adresse */
let netz = 0;
let eigeneIp = "203.0.113.7";

/** Echtes Better Auth im Speicher, die App will ein kürzeres Passwort und eigene Hooks */
function erzeugeAuth(eigeneHooks: Parameters<typeof betterAuth>[0]["databaseHooks"] = {}) {
  eigeneIp = `203.0.${++netz}.7`;
  const db: { user: unknown[]; session: unknown[]; account: unknown[]; verification: unknown[]; rateLimit: unknown[] } = {
    user: [],
    session: [],
    account: [],
    verification: [],
    rateLimit: [],
  };
  const auth = betterAuth(
    mitGrundlage(
      {
        baseURL: URL_,
        secret: "x".repeat(32),
        database: memoryAdapter(db),
        emailAndPassword: { enabled: true, minPasswordLength: 8, maxPasswordLength: 500 },
        databaseHooks: eigeneHooks,
      },
      { clientIpHeader: HEADER },
    ),
  );
  return { auth, db };
}

const anfrage = (pfad: string, { ip = eigeneIp, body, headers = {} }: { ip?: string; body?: unknown; headers?: Record<string, string> } = {}) =>
  new Request(`${URL_}/api/auth${pfad}`, {
    method: body === undefined ? "GET" : "POST",
    headers: { origin: URL_, "content-type": "application/json", [HEADER]: ip, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

const registrieren = (password: string, email = "a@example.de") => anfrage("/sign-up/email", { body: { email, password, name: "A" } });

describe("Mindestwerte für Better Auth", () => {
  it("verlangt 12 bis 128 Zeichen, auch wenn die App weniger oder mehr erlaubt", async () => {
    const { auth } = erzeugeAuth();
    expect((await auth.handler(registrieren("elf-zeichen"))).status).toBe(400);
    expect((await auth.handler(registrieren("x".repeat(129)))).status).toBe(400);
    expect((await auth.handler(registrieren("zwölf-zeiche"))).status).toBe(200);
  });

  it("Angriff: Name und E-Mail lassen sich nicht über Better Auth ändern", async () => {
    const { auth } = erzeugeAuth();
    expect((await auth.handler(anfrage("/update-user", { body: { name: "Mallory" } }))).status).toBe(404);
    expect((await auth.handler(anfrage("/change-email", { body: { newEmail: "m@example.de" } }))).status).toBe(404);
  });

  it("Angriff: neue X-Forwarded-For je Anfrage umgeht das Rate-Limit nicht", async () => {
    const { auth } = erzeugeAuth();
    const status = [];
    for (let i = 0; i < 21; i++) {
      status.push((await auth.handler(anfrage("/get-session", { headers: { "x-forwarded-for": `198.51.100.${i}` } }))).status);
    }
    expect(status.slice(0, 20).every((s) => s === 200)).toBe(true);
    expect(status[20]).toBe(429);
    // Eine andere geprüfte Adresse hat ihren eigenen Zähler
    expect((await auth.handler(anfrage("/get-session", { ip: "198.51.100.200" }))).status).toBe(200);
  });

  it("Angriff: höchstens 5 Codes des zweiten Faktors je Minute", async () => {
    const { auth } = erzeugeAuth();
    const status = [];
    for (let i = 0; i < 6; i++) status.push((await auth.handler(anfrage("/two-factor/verify-totp", { body: { code: "000000" } }))).status);
    expect(status[5]).toBe(429);
    expect(status.slice(0, 5)).not.toContain(429);
  });

  it("speichert keine Tokens des Anbieters, die Hooks der App laufen vorher", async () => {
    const eigener = vi.fn(async (account: Record<string, unknown>) => ({ data: { ...account, scope: "openid" } }));
    const { auth, db } = erzeugeAuth({ account: { create: { before: eigener } } });
    expect((await auth.handler(registrieren("zwölf-zeiche"))).status).toBe(200);
    const ctx = await auth.$context;
    const userId = (db.user[0] as { id: string }).id;
    await ctx.internalAdapter.createAccount({
      userId,
      providerId: "oidc",
      accountId: "sub-1",
      accessToken: "geheim",
      refreshToken: "geheim",
      idToken: "geheim",
    });
    const gespeichert = db.account.find((a) => (a as { providerId: string }).providerId === "oidc") as Record<string, unknown>;
    expect(eigener).toHaveBeenCalled();
    expect(gespeichert).toMatchObject({ scope: "openid", accessToken: null, refreshToken: null, idToken: null });
  });

  it("lässt eine Ablehnung der App stehen", async () => {
    const { auth, db } = erzeugeAuth({ account: { create: { before: async (a) => (a.providerId === "oidc" ? false : undefined) } } });
    expect((await auth.handler(registrieren("zwölf-zeiche"))).status).toBe(200);
    const ctx = await auth.$context;
    await ctx.internalAdapter.createAccount({ userId: (db.user[0] as { id: string }).id, providerId: "oidc", accountId: "sub-1" });
    expect(db.account.map((a) => (a as { providerId: string }).providerId)).toEqual(["credential"]);
  });

  it("übernimmt sonst die Konfiguration der App", () => {
    const optionen = mitGrundlage(
      {
        appName: "App",
        disabledPaths: ["/sign-in/social"],
        rateLimit: { storage: "database", max: 10, customRules: { "/sign-in/email": { window: 60, max: 3 } } },
        account: { accountLinking: { enabled: true, trustedProviders: ["oidc"], disableImplicitLinking: false } },
        logger: { level: "error", log: () => {} },
      },
      { clientIpHeader: HEADER, begrenzen: false },
    );
    expect(optionen.appName).toBe("App");
    expect(optionen.disabledPaths).toEqual(["/sign-in/social", "/update-user", "/change-email"]);
    expect(optionen.rateLimit).toMatchObject({ enabled: false, storage: "database", window: 60, max: 10 });
    expect(optionen.rateLimit?.customRules?.["/sign-in/email"]).toEqual({ window: 60, max: 3 });
    expect(optionen.account?.accountLinking).toEqual({ enabled: true, trustedProviders: ["oidc"], disableImplicitLinking: true });
    expect(optionen.account?.storeAccountCookie).toBe(false);
    expect(optionen.advanced?.ipAddress?.ipAddressHeaders).toEqual([HEADER]);
    expect(optionen.emailAndPassword).toBeUndefined();
  });

  it("schreibt nur die erste Zeile einer Meldung ins Log", () => {
    const fehler = vi.spyOn(console, "error").mockImplementation(() => {});
    mitGrundlage({}, { clientIpHeader: HEADER }).logger?.log?.("error", "Fehler\nparams: [geheim]");
    expect(fehler).toHaveBeenCalledWith("Better Auth: Fehler");
    fehler.mockRestore();
  });

  it("leert auch die Ablaufzeiten der Tokens", () => {
    expect(ohneAnbieterTokens({ id: "1", accessTokenExpiresAt: new Date() })).toMatchObject({
      id: "1",
      accessTokenExpiresAt: null,
      refreshTokenExpiresAt: null,
    });
  });
});
