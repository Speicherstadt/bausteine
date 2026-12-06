import { describe, expect, it } from "vitest";
import { createOriginCheck } from "./origin.ts";

// Behind the proxy the app sees an internal address; comparison uses the public origin
const check = createOriginCheck({ allowed: ["https://haben.example.de/"] });
const request = (method: string, headers: Record<string, string> = {}) => check(new Request("http://app:3000/_serverFn/x", { method, headers }));
const ok = (method: string, headers?: Record<string, string>) => request(method, headers).ok;

describe("Cross-origin request protection (CSRF)", () => {
  it("allows state-changing requests from the app's own origin", () => {
    expect(ok("POST", { "sec-fetch-site": "same-origin" })).toBe(true);
    expect(ok("POST", { origin: "https://haben.example.de" })).toBe(true);
    expect(ok("DELETE", { referer: "https://haben.example.de/invoices/1" })).toBe(true);
  });

  it("Angriff: form submission or fetch from a foreign site", () => {
    expect(request("POST", { "sec-fetch-site": "cross-site" })).toEqual({ ok: false, reason: "Sec-Fetch-Site: cross-site" });
    expect(ok("POST", { origin: "https://evil.example" })).toBe(false);
    expect(ok("PUT", { referer: "https://evil.example/page" })).toBe(false);
  });

  it("Angriff: sibling subdomain that can send the cookie with SameSite=Lax", () => {
    expect(ok("POST", { "sec-fetch-site": "same-site" })).toBe(false);
    expect(ok("POST", { origin: "https://other.example.de" })).toBe(false);
  });

  it("Angriff: Sec-Fetch-Site takes precedence over a matching Origin", () => {
    // When the browser sets Sec-Fetch-Site, it is more reliable than any other header
    expect(ok("POST", { "sec-fetch-site": "cross-site", origin: "https://haben.example.de" })).toBe(false);
    expect(ok("POST", { "sec-fetch-site": "none" })).toBe(false);
  });

  it("Angriff: Origin null, wrong scheme, or wrong port", () => {
    expect(ok("POST", { origin: "null" })).toBe(false);
    expect(ok("POST", { origin: "http://haben.example.de" })).toBe(false);
    expect(ok("POST", { origin: "https://haben.example.de:8443" })).toBe(false);
    expect(ok("POST", { origin: "https://haben.example.de.evil.example" })).toBe(false);
    expect(ok("POST", { referer: "not a url" })).toBe(false);
  });

  it("does not check safe read-only methods", () => {
    for (const method of ["GET", "HEAD", "OPTIONS", "get"]) expect(ok(method, { "sec-fetch-site": "cross-site" })).toBe(true);
  });

  it("follows the configured policy when no origin header is present", () => {
    expect(ok("POST")).toBe(true);
    const strict = createOriginCheck({ allowed: ["https://haben.example.de"], withoutOrigin: "deny" });
    expect(strict(new Request("http://app:3000/x", { method: "POST" }))).toEqual({ ok: false, reason: "Missing origin" });
  });

  it("supports multiple allowed origins", () => {
    const two = createOriginCheck({ allowed: ["https://a.example.de", "http://localhost:3000"] });
    expect(two(new Request("http://app/x", { method: "POST", headers: { origin: "http://localhost:3000" } })).ok).toBe(true);
  });
});
