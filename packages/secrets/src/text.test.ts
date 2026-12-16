import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseKey } from "./key.ts";
import { freshPool, KEY_BASE64, poolHolds, sharedPool, testKey } from "./test-helpers.ts";
import { decryptText, encryptText, keyIdOfText } from "./text.ts";

/**
 * Made with verschluesseln() of Speicherstadt/steuerzentrale @ d8e7a57 (apps/zentrale/src/modules/geheim), key
 * KEY_BASE64, purpose "accounts\ntoken\n42", plain text "s3cr3t-äöü".
 */
const STEUERZENTRALE = "v1.630dcd29.r2biTkxG1FZN3AkWkUihLDWzhL79eTUUH1gm-J_Fv8ji96ett8By5is";
const PURPOSE = "accounts\ntoken\n42";
/** Made the same way; purpose and plain text beyond ASCII and beyond the Basic Multilingual Plane */
const STEUERZENTRALE_UTF8 = "v1.630dcd29.cHS_BEQLTwGJ5KDSMd_iw4Bv2t6ebGu2fSfosADYFKSXGPXoc3vw8JuBnV8HdjMRr6LhoMrj3nUWrVc";
const PURPOSE_UTF8 = "geheimnisse:b1:Schlüssel für Müller & Söhne €";
const PLAIN_UTF8 = "Grüße aus Köln: 🔑 100 €";
/** Made with verschluesseln() of Speicherstadt/soll @ 07d6ebb: same key, purpose "vapid", no key id */
const SOLL = "v1.fz8YmPnw34HRh9MWhC1RX6BhvT7ulCFW5e_3reQ";

const key = testKey();
const other = testKey(9);

/** The code points of a text, readable in the output of a failed test */
const codePoints = (text: string) => Array.from(text, (c) => `U+${c.codePointAt(0)?.toString(16).toUpperCase()}`).join(" ");

describe("Text", () => {
  it("reads a value written by Steuerzentrale, bit for bit", () => {
    const parsed = parseKey(KEY_BASE64);
    if (!parsed.ok) throw new Error("key");
    expect(decryptText([parsed.key], PURPOSE, STEUERZENTRALE)).toEqual({ ok: true, value: "s3cr3t-äöü" });
    expect(keyIdOfText(STEUERZENTRALE)).toBe("630dcd29");
    expect(decryptText([parsed.key], PURPOSE_UTF8, STEUERZENTRALE_UTF8)).toEqual({ ok: true, value: PLAIN_UTF8 });
  });

  it("writes what the README describes: opened with AES-GCM only, purpose and text as UTF-8", () => {
    const raw = Buffer.from(encryptText(key, PURPOSE_UTF8, PLAIN_UTF8).split(".")[2] ?? "", "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key.bytes, raw.subarray(0, 12), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(`${PURPOSE_UTF8}\n630dcd29`, "utf8"));
    decipher.setAuthTag(raw.subarray(12, 28));
    expect(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")).toBe(PLAIN_UTF8);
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

  it("a text cut inside a surrogate pair is refused: it would come back as another text", () => {
    // slice() through an emoji, or JSON with "\ud83d", leaves an unpaired surrogate; as UTF-8 it becomes U+FFFD
    for (const plain of ["🔑".slice(0, 1), "🔑".slice(1), `token-${JSON.parse('"\\ud83d"')}`]) {
      expect(() => encryptText(key, "p", plain)).toThrow("unpaired surrogate");
    }
    // The message says what is wrong, not what the secret is
    const message = (() => {
      try {
        return encryptText(key, "p", "token-4711\uD83D");
      } catch (error) {
        return String(error);
      }
    })();
    expect(message).toContain("encryptText");
    expect(message).not.toContain("4711");
  });

  it("a plain text that is no text is refused, as untyped code may pass it", () => {
    // The cipher takes bytes where it expects text, and decryptText reads them as UTF-8: 0xFF would come back as U+FFFD
    expect(() => encryptText(key, "p", new Uint8Array([0xff, 0x41]) as unknown as string)).toThrow("plain text");
  });

  it("every other text comes back as it went in", () => {
    // Pairs, U+FFFD itself, NUL, a byte order mark and noncharacters are text like any other
    for (const plain of ["", "🔑", "\uD83D\uDD11", "a\uFFFD", "\u0000", "\uFEFFx", "\uFFFE\uFFFF", PLAIN_UTF8]) {
      const opened = decryptText([key], "p", encryptText(key, "p", plain));
      expect(opened.ok && codePoints(opened.value)).toBe(codePoints(plain));
    }
  });

  it("Angriff: an app that hands out the memory behind one of its small Buffers does not hand out a plain text", () => {
    // Under Node that memory is the pool all small Buffers share (test-helpers.ts). Under Bun this shows nothing.
    // The text itself stays a string of the engine either way; looked for are its bytes in that shared memory.
    const plain = `token-${randomBytes(24).toString("hex")} 🔑`;
    const bytes = new TextEncoder().encode(plain);
    const written = sharedPool();
    const value = encryptText(key, "accounts.token", plain);
    const afterWriting = poolHolds([written, sharedPool()], bytes);
    // In a pool of its own, so that only what reading leaves behind counts
    const read = freshPool();
    expect(decryptText([key], "accounts.token", value)).toEqual({ ok: true, value: plain });
    const afterReading = poolHolds([read, sharedPool()], bytes);
    expect({ encryptText: afterWriting, decryptText: afterReading }).toEqual({ encryptText: false, decryptText: false });
    // The search does find what a Buffer holds
    expect(poolHolds([Buffer.from(plain).buffer], bytes)).toBe(true);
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

  it("a key object with an id that is not 8 hex digits writes nothing: the value could not be read again", () => {
    // "v1.main.…" would come back as not_a_secret, which an app that still migrates takes for plain text
    for (const id of ["main", "ABCDEF01", "abcdef0", "abcdef012", "p\nabcdef0", 12345678 as unknown as string]) {
      expect(() => encryptText({ id, bytes: key.bytes }, "p", "secret")).toThrow("not a key");
    }
  });

  it("Angriff: a key object whose bytes are text of 32 characters", () => {
    // AES takes a string for a key and uses its characters: a passphrase would encrypt as it stands
    const passphrase = "correct horse battery staple, ok";
    const broken = { id: key.id, bytes: passphrase as unknown as Uint8Array };
    expect(() => encryptText(broken, "p", "secret")).toThrow("not a key");
    // A value sealed with the characters by hand does not open either
    const nonce = Buffer.alloc(12, 2);
    const cipher = createCipheriv("aes-256-gcm", passphrase, nonce);
    cipher.setAAD(Buffer.from(`p\n${key.id}`, "utf8"));
    const ciphertext = Buffer.concat([cipher.update("secret", "utf8"), cipher.final()]);
    const value = `v1.${key.id}.${Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString("base64url")}`;
    expect(decryptText([broken], "p", value)).toEqual({ ok: false, reason: "invalid" });
  });

  it("Angriff: a value moved to another purpose", () => {
    const value = encryptText(key, "accounts.token:1", "x");
    expect(decryptText([key], "accounts.token:2", value)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptText([key], "", value)).toEqual({ ok: false, reason: "invalid" });
    expect(() => encryptText(key, "", "x")).toThrow();
  });

  it("Angriff: a value moved to a purpose that differs only in an unpaired surrogate", () => {
    // As UTF-8 every unpaired surrogate is written as U+FFFD, so these purposes would share their additional data
    const value = encryptText(key, "files:a\uFFFD", "x");
    expect(decryptText([key], "files:a\uD800", value)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptText([key], "files:a\uDC00", value)).toEqual({ ok: false, reason: "invalid" });
    expect(() => encryptText(key, "files:a\uD800", "x")).toThrow();
    // A pair is a character like any other
    expect(decryptText([key], "files:😀", encryptText(key, "files:😀", "x"))).toEqual({ ok: true, value: "x" });
  });

  it("Angriff: a purpose that is no text, as untyped code may pass it", () => {
    // In a template every plain object reads "[object Object]": all of them would be one purpose
    const row = (id: number) => ({ table: "accounts", id }) as unknown as string;
    expect(() => encryptText(key, row(1), "x")).toThrow();
    const value = encryptText(key, "[object Object]", "x");
    expect(decryptText([key], row(2), value)).toEqual({ ok: false, reason: "invalid" });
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

  it("Angriff: the same bytes in another spelling of base64url", () => {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    // 29 bytes are 39 characters; the last one carries two bits that belong to no byte, and the decoder ignores them
    const value = encryptText(key, "p", "x");
    const respelled = `${value.slice(0, -1)}${alphabet[alphabet.indexOf(value.at(-1) ?? "") ^ 1]}`;
    expect(respelled).not.toBe(value);
    expect(Buffer.from(respelled.split(".")[2] ?? "", "base64url").equals(Buffer.from(value.split(".")[2] ?? "", "base64url"))).toBe(true);
    expect(decryptText([key], "p", respelled)).toEqual({ ok: false, reason: "invalid" });
    // 30 bytes are 40 characters; a 41st stands for no byte, and the decoder drops it
    expect(decryptText([key], "p", `${encryptText(key, "p", "xy")}A`)).toEqual({ ok: false, reason: "invalid" });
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
      value.replace(key.id, key.id.toUpperCase()),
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
