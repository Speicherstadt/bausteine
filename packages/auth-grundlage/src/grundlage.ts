/*
 * Mindestwerte für Better Auth, zusammengeführt aus Haben und Belegt. Die App schreibt ihre Konfiguration wie bisher und
 * gibt sie durch mitGrundlage(); was darunter liegt, hebt die Funktion an, eigene Hooks der App bleiben und laufen zuerst.
 */
import type { BetterAuthOptions, GenericEndpointContext } from "better-auth";

export const PASSWORT_MIN = 12;
export const PASSWORT_MAX = 128;

/**
 * Name, Bild und E-Mail ändern die Apps nicht über Better Auth: das schriebe ohne Audit-Akteur und an der Rollenprüfung
 * vorbei. Gesperrt mit disabledPaths, also vor Rate-Limit und Endpunkt (better-auth/dist/api/index.mjs, onRequest: 404).
 */
export const GESPERRTE_PFADE = ["/update-user", "/change-email"] as const;

/** Ersetzt die Regel des Plugins two-factor (3 in 10 s): höchstens 5 Codes je Minute und Adresse (aus Belegt); die Sperre des Plugins nach Fehlversuchen bleibt */
const ZWEITER_FAKTOR = { window: 60, max: 5 };
const STRENGE_REGELN = {
  "/two-factor/verify-totp": ZWEITER_FAKTOR,
  "/two-factor/verify-backup-code": ZWEITER_FAKTOR,
  "/two-factor/verify-otp": ZWEITER_FAKTOR,
};

export interface Grundlage {
  /**
   * Header, in den die App vor dem Handler die geprüfte Client-Adresse schreibt (@speicherstadt/auth-sicherheit/client-ip),
   * nachdem sie einen mitgeschickten Wert entfernt hat. Better Auth liest nur ihn, nie X-Forwarded-For.
   */
  clientIpHeader: string;
  /** Anmeldeversuche begrenzen; nur Tests schalten das ab, die viele Konten in kurzer Zeit anlegen. Standard: true */
  begrenzen?: boolean;
}

/** Ein Konto ohne Tokens des Anbieters: gespeichert wären sie ein Geheimnis im Klartext, gebraucht werden sie nicht */
export function ohneAnbieterTokens<T extends object>(account: T): T {
  return { ...account, accessToken: null, refreshToken: null, idToken: null, accessTokenExpiresAt: null, refreshTokenExpiresAt: null };
}

type Hook<A> = (account: A, ctx: GenericEndpointContext | null) => Promise<boolean | undefined | { data: Partial<A> & Record<string, unknown> }>;

/** Erst der Hook der App, dann ohne Tokens; lehnt die App ab (false), bleibt es dabei */
function tokensEntfernen<A extends Record<string, unknown>>(eigener: Hook<A> | undefined): Hook<A> {
  return async (account, ctx) => {
    const ergebnis = await eigener?.(account, ctx);
    if (ergebnis === false) return false;
    const daten = typeof ergebnis === "object" ? { ...account, ...ergebnis.data } : account;
    return { data: ohneAnbieterTokens(daten) };
  };
}

/** Nur die erste Zeile der festen Meldung: Argumente und Folgezeilen können SQL-Parameter und Sitzungstokens enthalten */
const sichererLogger: NonNullable<BetterAuthOptions["logger"]> = {
  level: "error",
  log: (_level, message) => console.error(`Better Auth: ${message.split("\n")[0]!.slice(0, 200)}`),
};

export function mitGrundlage<O extends BetterAuthOptions>(optionen: O, grundlage: Grundlage): O & BetterAuthOptions {
  const { emailAndPassword: passwort, rateLimit, account, databaseHooks: hooks } = optionen;
  const kontoHooks = hooks?.account;
  return {
    ...optionen,
    emailAndPassword: passwort && {
      ...passwort,
      minPasswordLength: Math.max(passwort.minPasswordLength ?? 0, PASSWORT_MIN),
      maxPasswordLength: Math.min(passwort.maxPasswordLength ?? PASSWORT_MAX, PASSWORT_MAX),
    },
    disabledPaths: [...new Set([...(optionen.disabledPaths ?? []), ...GESPERRTE_PFADE])],
    // Better Auth begrenzt sonst nur in Produktion (NODE_ENV); eine strengere Regel der App bleibt
    rateLimit: {
      window: 60,
      max: 20,
      ...rateLimit,
      enabled: grundlage.begrenzen ?? true,
      customRules: { ...STRENGE_REGELN, ...rateLimit?.customRules },
    },
    advanced: { ...optionen.advanced, ipAddress: { ...optionen.advanced?.ipAddress, ipAddressHeaders: [grundlage.clientIpHeader] } },
    account: {
      ...account,
      // Keine Verknüpfung über die gleiche E-Mail: weder die Apps noch jeder Anbieter bestätigen Adressen verlässlich
      accountLinking: { ...account?.accountLinking, disableImplicitLinking: true },
      // Das Konto-Cookie trüge die Tokens des Anbieters im Browser
      storeAccountCookie: false,
    },
    databaseHooks: {
      ...hooks,
      account: {
        ...kontoHooks,
        create: { ...kontoHooks?.create, before: tokensEntfernen(kontoHooks?.create?.before as Hook<Record<string, unknown>> | undefined) },
        update: { ...kontoHooks?.update, before: tokensEntfernen(kontoHooks?.update?.before as Hook<Record<string, unknown>> | undefined) },
      },
    },
    logger: optionen.logger?.log ? optionen.logger : sichererLogger,
  } as O;
}
