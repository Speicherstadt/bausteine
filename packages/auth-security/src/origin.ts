export interface OriginOptions {
  /** Allowed origins of the app itself, e.g. ["https://haben.example.de"]; paths and trailing slashes are ignored */
  allowed: readonly string[];
  /**
   * Without Sec-Fetch-Site, Origin, and Referer the request did not come from a modern browser (curl, script, server).
   * "allow" (default): authentication alone decides, since a foreign browser always sends at least one of these headers.
   */
  withoutOrigin?: "allow" | "deny";
}

export type OriginResult = { ok: true } | { ok: false; reason: string };

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Framework-agnostic CSRF protection for state-changing requests. Checks Sec-Fetch-Site first: only "same-origin"
 * passes. "same-site" is not enough, because a sibling subdomain (another instance or third-party service under the
 * same registrable domain) could attach the session cookie with SameSite=Lax. Without Sec-Fetch-Site (older browsers),
 * Origin — or, absent Origin, Referer — must match an allowed origin. Complements SameSite on cookies; does not replace it.
 *
 * Sources: Fetch Metadata Request Headers (W3C), OWASP Cross-Site Request Forgery Prevention Cheat Sheet.
 */
export function createOriginCheck(options: OriginOptions): (request: Request) => OriginResult {
  const allowed = new Set(options.allowed.map((o) => new URL(o).origin));
  const matches = (url: string) => {
    try {
      return allowed.has(new URL(url).origin);
    } catch {
      return false;
    }
  };

  return (request) => {
    if (SAFE_METHODS.has(request.method.toUpperCase())) return { ok: true };
    const site = request.headers.get("sec-fetch-site");
    if (site) return site === "same-origin" ? { ok: true } : { ok: false, reason: `Sec-Fetch-Site: ${site}` };
    const origin = request.headers.get("origin");
    // Sandboxed iframes and cross-origin redirects send "null"; that is never the app itself
    if (origin) return matches(origin) ? { ok: true } : { ok: false, reason: `Origin: ${origin}` };
    const referer = request.headers.get("referer");
    if (referer) return matches(referer) ? { ok: true } : { ok: false, reason: "Cross-origin Referer" };
    return options.withoutOrigin === "deny" ? { ok: false, reason: "Missing origin" } : { ok: true };
  };
}
