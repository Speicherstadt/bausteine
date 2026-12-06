import { describe, expect, it } from "vitest";
import { bearerToken, createApiToken, hashApiToken } from "./api-token.ts";

const bearer = (value: string) => new Headers({ authorization: value });

describe("API tokens", () => {
  it("generates 256 bits of entropy after the prefix and stores only the hash", () => {
    const { token, hash, display } = createApiToken("hb_");
    expect(token).toMatch(/^hb_[A-Za-z0-9_-]{43}$/);
    expect(hash).toBe(hashApiToken(token));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(display).toBe(token.slice(0, 7));
    expect(createApiToken("hb_").token).not.toBe(token);
  });

  it("rejects prefixes that secret scanners struggle to detect", () => {
    for (const invalid of ["hb", "HB_", "_", "hb-", "verylongprefix_"]) expect(() => createApiToken(invalid), invalid).toThrow(/prefix/);
  });

  it("reads the token from the Bearer header", () => {
    const { token } = createApiToken("hb_");
    expect(bearerToken(bearer(`Bearer ${token}`), ["hb_"])).toBe(token);
    expect(bearerToken(bearer(`bearer  ${token}`), ["hb_", "hba_"])).toBe(token);
    expect(bearerToken(bearer("Bearer hba_abc"), ["hb_", "hba_"])).toBe("hba_abc");
  });

  it("does not forward foreign, empty, or malformed tokens", () => {
    expect(bearerToken(new Headers(), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Bearer belegt_abc"), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Bearer hb_"), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Basic aGI6eA=="), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("Bearer hb_abc extra"), ["hb_"])).toBeNull();
    expect(bearerToken(bearer("hb_abc"), ["hb_"])).toBeNull();
  });
});
