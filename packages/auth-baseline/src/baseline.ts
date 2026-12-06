/*
 * Security baseline for Better Auth, combined from Haben and Belegt. The app writes its configuration as usual and
 * passes it through withBaseline(); anything below the floor is raised, and the app's own hooks stay intact and run first.
 */
import type { BetterAuthOptions, GenericEndpointContext } from "better-auth";

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 128;

/**
 * Apps do not let users change name, image, or email through Better Auth: that would write without an audit actor and
 * bypass role checks. Blocked via disabledPaths, i.e. before rate limiting and the endpoint (better-auth/dist/api/index.mjs, onRequest: 404).
 */
export const BLOCKED_PATHS = ["/update-user", "/change-email"] as const;

/** Replaces the two-factor plugin rule (3 in 10 s): at most 5 codes per minute and address (from Belegt); the plugin's failure lockout stays */
const TWO_FACTOR_LIMIT = { window: 60, max: 5 };
const STRICT_RULES = {
  "/two-factor/verify-totp": TWO_FACTOR_LIMIT,
  "/two-factor/verify-backup-code": TWO_FACTOR_LIMIT,
  "/two-factor/verify-otp": TWO_FACTOR_LIMIT,
};

export interface Baseline {
  /**
   * Header into which the app writes the verified client address before calling the handler (@speicherstadt/auth-security/client-ip),
   * after stripping any client-supplied value. Better Auth reads only this header, never X-Forwarded-For.
   */
  clientIpHeader: string;
  /** Enable rate limiting; only tests that create many accounts quickly should turn this off. Default: true */
  rateLimit?: boolean;
}

/** Account without provider tokens: stored, they would be plaintext secrets, and the apps do not need them */
export function withoutProviderTokens<T extends object>(account: T): T {
  return { ...account, accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null };
}

type Hook<A> = (account: A, ctx: GenericEndpointContext | null) => Promise<boolean | undefined | { data: Partial<A> & Record<string, unknown> }>;

/** Runs the app's hook first, then strips provider tokens; if the app rejects (false), that stands */
function stripTokens<A extends Record<string, unknown>>(appHook: Hook<A> | undefined): Hook<A> {
  return async (account, ctx) => {
    const result = await appHook?.(account, ctx);
    if (result === false) return false;
    const data = typeof result === "object" ? { ...account, ...result.data } : account;
    return { data: withoutProviderTokens(data) };
  };
}

/** First line of the fixed message only: arguments and subsequent lines may contain SQL parameters and session tokens */
const safeLogger: NonNullable<BetterAuthOptions["logger"]> = {
  level: "error",
  log: (_level, message) => console.error(`Better Auth: ${message.split("\n")[0]!.slice(0, 200)}`),
};

export function withBaseline<O extends BetterAuthOptions>(options: O, baseline: Baseline): O & BetterAuthOptions {
  const { emailAndPassword, rateLimit, account, databaseHooks: hooks } = options;
  const accountHooks = hooks?.account;
  return {
    ...options,
    emailAndPassword: emailAndPassword && {
      ...emailAndPassword,
      minPasswordLength: Math.max(emailAndPassword.minPasswordLength ?? 0, PASSWORD_MIN),
      maxPasswordLength: Math.min(emailAndPassword.maxPasswordLength ?? PASSWORD_MAX, PASSWORD_MAX),
    },
    disabledPaths: [...new Set([...(options.disabledPaths ?? []), ...BLOCKED_PATHS])],
    // Better Auth otherwise rate-limits only in production (NODE_ENV); a stricter app rule stays
    rateLimit: {
      window: 60,
      max: 20,
      ...rateLimit,
      enabled: baseline.rateLimit ?? true,
      customRules: { ...STRICT_RULES, ...rateLimit?.customRules },
    },
    advanced: { ...options.advanced, ipAddress: { ...options.advanced?.ipAddress, ipAddressHeaders: [baseline.clientIpHeader] } },
    account: {
      ...account,
      // No linking by email address: neither the apps nor every provider reliably verify addresses
      accountLinking: { ...account?.accountLinking, disableImplicitLinking: true },
      // The account cookie would carry provider tokens in the browser
      storeAccountCookie: false,
    },
    databaseHooks: {
      ...hooks,
      account: {
        ...accountHooks,
        create: { ...accountHooks?.create, before: stripTokens(accountHooks?.create?.before as Hook<Record<string, unknown>> | undefined) },
        update: { ...accountHooks?.update, before: stripTokens(accountHooks?.update?.before as Hook<Record<string, unknown>> | undefined) },
      },
    },
    logger: options.logger?.log ? options.logger : safeLogger,
  } as O;
}
