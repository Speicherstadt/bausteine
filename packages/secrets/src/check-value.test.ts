import { describe, expect, it } from "vitest";
import { createCheckValue, verifyCheckValue } from "./check-value.ts";
import { testKey } from "./test-helpers.ts";
import { encryptText } from "./text.ts";

const key = testKey();
const old = testKey(9);

describe("Check value", () => {
  it("accepts the key that wrote it", () => {
    expect(verifyCheckValue([key], "app/key-check", createCheckValue(key, "app/key-check"))).toEqual({ ok: true, current: true });
  });

  it("rotation: a value of an old key passes and says it wants renewing", () => {
    const value = createCheckValue(old, "app/key-check");
    expect(verifyCheckValue([key, old], "app/key-check", value)).toEqual({ ok: true, current: false });
    expect(verifyCheckValue([key, old], "app/key-check", createCheckValue(key, "app/key-check"))).toEqual({ ok: true, current: true });
  });

  it("Angriff: a start with the wrong key, naming the key the store was written with", () => {
    const value = createCheckValue(old, "app/key-check");
    expect(verifyCheckValue([key], "app/key-check", value)).toEqual({ ok: false, reason: "unknown_key", keyId: old.id });
    expect(verifyCheckValue([], "app/key-check", value)).toEqual({ ok: false, reason: "unknown_key", keyId: old.id });
  });

  it("Angriff: another secret of the store put in the check value's place", () => {
    // Another purpose does not open; the same purpose with other content is not the check value
    expect(verifyCheckValue([key], "app/key-check", encryptText(key, "accounts.token:1", "x"))).toEqual({ ok: false, reason: "invalid", keyId: key.id });
    expect(verifyCheckValue([key], "app/key-check", encryptText(key, "app/key-check", "x"))).toEqual({ ok: false, reason: "invalid", keyId: key.id });
    expect(verifyCheckValue([key], "app/key-check", "")).toEqual({ ok: false, reason: "not_a_secret", keyId: undefined });
  });
});
