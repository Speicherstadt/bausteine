import { describe, expect, it } from "vitest";
import { oidcAccountId, oidcSubject } from "./oidc.ts";

describe("OIDC provider account identifier", () => {
  it("builds the identifier from issuer and sub without a trailing slash", () => {
    expect(oidcSubject("https://id.example.de/", "42")).toBe('["https://id.example.de","42"]');
    expect(oidcAccountId("https://id.example.de")({ profile: { sub: "42" } })).toBe(oidcSubject("https://id.example.de", "42"));
  });

  it("Angriff: the same sub at another issuer maps to a different account", () => {
    expect(oidcSubject("https://a.example", "42")).not.toBe(oidcSubject("https://b.example", "42"));
  });

  it("Angriff: missing sub returns an empty identifier instead of sharing one account", () => {
    const accountId = oidcAccountId("https://id.example.de");
    for (const profile of [{}, { sub: "" }, { sub: 42 }, { sub: null }]) expect(accountId({ profile })).toBe("");
  });
});
