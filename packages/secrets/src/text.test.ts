import { describe, expect, it } from "vitest";
import { parseKey } from "./key.ts";
import { KEY_BASE64, testKey } from "./test-helpers.ts";
import { decryptText, encryptText, keyIdOfText } from "./text.ts";

/**
 * Made with verschluesseln() of Speicherstadt/steuerzentrale @ d8e7a57 (apps/zentrale/src/modules/geheim), key
 * KEY_BASE64, purpose "accounts\ntoken\n42", plain text "s3cr3t-äöü".
 */
const STEUERZENTRALE = "v1.630dcd29.r2biTkxG1FZN3AkWkUihLDWzhL79eTUUH1gm-J_Fv8ji96ett8By5is";
const PURPOSE = "accounts\ntoken\n42";
/** Made with verschluesseln() of Speicherstadt/soll @ 07d6ebb: same key, purpose "vapid", no key id */
const SOLL = "v1.fz8YmPnw34HRh9MWhC1RX6BhvT7ulCFW5e_3reQ";

const key = testKey();
const other = testKey(9);

describe("Text", () => {
  it("reads a value written by Steuerzentrale, bit for bit", () => {
    const parsed = parseKey(KEY_BASE64);
    if (!parsed.ok) throw new Error("key");
    expect(decryptText([parsed.key], PURPOSE, STEUERZENTRALE)).toEqual({ ok: true, value: "s3cr3t-äöü" });
    expect(keyIdOfText(STEUERZENTRALE)).toBe("630dcd29");
  });

  it("writes the same format and a fresh nonce each time", () => {
    const value = encryptText(key, "users.totp:7", "geheim");
    expect(value).toMatch(/^v1\.630dcd29\.[A-Za-z0-9_-]+$/);
    // nonce 12 + tag 16 + 6 bytes of text
    expect(Buffer.from(value.split(".")[2] ?? "", "base64url")).toHaveLength(34);
    expect(encryptText(key, "users.totp:7", "geheim")).not.toBe(value);
    expect(decryptText([key], "users.totp:7", value)).toEqual({ ok: true, value: "geheim" });
    expect(decryptText([key], "p", encryptText(key, "p", ""))).toEqual({ ok: true, value: "" });
  });

  it("rotation: reads values of the old key, names the key of each value", () => {
    const old = encryptText(other, "p", "alt");
    const fresh = encryptText(key, "p", "neu");
    expect(decryptText([key, other], "p", old)).toEqual({ ok: true, value: "alt" });
    expect(decryptText([key, other], "p", fresh)).toEqual({ ok: true, value: "neu" });
    expect(keyIdOfText(old)).toBe(other.id);
  });

  it("two keys with the same id are both tried", () => {
    const twin = { id: key.id, bytes: other.bytes };
    const value = encryptText(twin, "p", "x");
    expect(decryptText([key, twin], "p", value)).toEqual({ ok: true, value: "x" });
  });

  it("Angriff: a value moved to another purpose", () => {
    const value = encryptText(key, "accounts.token:1", "x");
    expect(decryptText([key], "accounts.token:2", value)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptText([key], "", value)).toEqual({ ok: false, reason: "invalid" });
    expect(() => encryptText(key, "", "x")).toThrow();
  });

  it("Angriff: a changed value", () => {
    const value = encryptText(key, "p", "klartext");
    const raw = Buffer.from(value.split(".")[2] ?? "", "base64url");
    for (const index of [0, 11, 12, 27, 28, raw.length - 1]) {
      const changed = Buffer.from(raw);
      changed[index] = (changed[index] ?? 0) ^ 0x01;
      expect(decryptText([key], "p", `v1.${key.id}.${changed.toString("base64url")}`)).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("Angriff: a shortened tag or value", () => {
    const raw = Buffer.from(encryptText(key, "p", "").split(".")[2] ?? "", "base64url");
    expect(raw).toHaveLength(28);
    for (const length of [0, 1, 12, 16, 27]) {
      const result = decryptText([key], "p", `v1.${key.id}.${raw.subarray(0, length).toString("base64url")}`);
      expect(result.ok).toBe(false);
    }
  });

  it("Angriff: the wrong key, an unknown key, a rewritten key id", () => {
    const value = encryptText(key, "p", "x");
    expect(decryptText([other], "p", value)).toEqual({ ok: false, reason: "unknown_key" });
    expect(decryptText([], "p", value)).toEqual({ ok: false, reason: "unknown_key" });
    // The id is part of the additional data: relabelled to another known key, the value does not open
    const relabelled = value.replace(key.id, other.id);
    expect(decryptText([key, other], "p", relabelled)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptText([{ id: other.id, bytes: key.bytes }], "p", relabelled)).toEqual({ ok: false, reason: "invalid" });
  });

  it("Angriff: another version, another format, plain text", () => {
    const value = encryptText(key, "p", "x");
    for (const foreign of [
      value.replace("v1.", "v2."),
      value.replace("v1.", "V1."),
      SOLL,
      "v1:aaaa:bbbb",
      "",
      "klartext",
      `${value}.x`,
      `${value}=`,
      ` ${value}`,
      `${value}\n`,
      `v1.${key.id}.`,
    ]) {
      expect(decryptText([key], "p", foreign)).toEqual({ ok: false, reason: "not_a_secret" });
      expect(keyIdOfText(foreign)).toBeUndefined();
    }
  });
});
