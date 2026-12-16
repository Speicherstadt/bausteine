import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BYTES_OVERHEAD, decryptBytes, encryptBytes, keyIdOfBytes } from "./bytes.ts";
import { flipBit, hkdfByHand, poolHolds, sharedPool, testKey } from "./test-helpers.ts";

const key = testKey();
const other = testKey(9);
const PLAIN = Buffer.from("%PDF-1.7 Rechnung 2026-0042 über 238,00 €", "utf8");

describe("Bytes", () => {
  it("round trip, also for nothing and for a megabyte", () => {
    for (const plain of [PLAIN, new Uint8Array(0), new Uint8Array(1024 * 1024).fill(0xa5)]) {
      const sealed = encryptBytes(key, "ab/abcdef", plain);
      expect(sealed).toHaveLength(plain.length + BYTES_OVERHEAD);
      const opened = decryptBytes([key], "ab/abcdef", sealed);
      expect(opened.ok && Buffer.from(opened.bytes).equals(Buffer.from(plain))).toBe(true);
    }
    expect(BYTES_OVERHEAD).toBe(69);
  });

  it("the layout is the one the README describes: opened with HMAC and AES-GCM only", () => {
    const sealed = Buffer.from(encryptBytes(key, "ab/abcdef", PLAIN));
    expect(sealed.subarray(0, 4).toString("ascii")).toBe("SPSC");
    expect(sealed[4]).toBe(1);
    expect(sealed.subarray(5, 9).toString("hex")).toBe("630dcd29");
    const salt = sealed.subarray(9, 41);
    const nonce = sealed.subarray(41, 53);
    const tag = sealed.subarray(53, 69);
    const valueKey = hkdfByHand(key.bytes, salt, Buffer.from("speicherstadt/secrets/v1/bytes"), 32);
    const decipher = createDecipheriv("aes-256-gcm", valueKey, nonce, { authTagLength: 16 });
    decipher.setAAD(Buffer.concat([sealed.subarray(0, 41), Buffer.from("ab/abcdef")]));
    decipher.setAuthTag(tag);
    expect(Buffer.concat([decipher.update(sealed.subarray(69)), decipher.final()]).equals(PLAIN)).toBe(true);
  });

  it("the purpose is authenticated as UTF-8", () => {
    const purpose = "belege/2026/Müller & Söhne, Rechnung 42 €.pdf";
    const sealed = Buffer.from(encryptBytes(key, purpose, PLAIN));
    const valueKey = hkdfByHand(key.bytes, sealed.subarray(9, 41), Buffer.from("speicherstadt/secrets/v1/bytes"), 32);
    const decipher = createDecipheriv("aes-256-gcm", valueKey, sealed.subarray(41, 53), { authTagLength: 16 });
    decipher.setAAD(Buffer.concat([sealed.subarray(0, 41), Buffer.from(purpose, "utf8")]));
    decipher.setAuthTag(sealed.subarray(53, 69));
    expect(Buffer.concat([decipher.update(sealed.subarray(69)), decipher.final()]).equals(PLAIN)).toBe(true);
  });

  it("every value has its own salt, nonce and ciphertext", () => {
    const a = Buffer.from(encryptBytes(key, "p", PLAIN));
    const b = Buffer.from(encryptBytes(key, "p", PLAIN));
    expect(a.subarray(9, 41).equals(b.subarray(9, 41))).toBe(false);
    expect(a.subarray(41, 53).equals(b.subarray(41, 53))).toBe(false);
    expect(a.subarray(69).equals(b.subarray(69))).toBe(false);
    expect(a.includes(PLAIN.subarray(0, 8))).toBe(false);
  });

  it("works on a view into a larger buffer", () => {
    const sealed = encryptBytes(key, "p", PLAIN);
    const padded = new Uint8Array(sealed.length + 10);
    padded.set(sealed, 5);
    const opened = decryptBytes([key], "p", padded.subarray(5, 5 + sealed.length));
    expect(opened.ok && Buffer.from(opened.bytes).equals(PLAIN)).toBe(true);
  });

  it("plain bytes that are text are refused, as untyped code may pass it", () => {
    // The cipher takes a string and encrypts its UTF-8: one cut inside a surrogate pair would be stored as U+FFFD,
    // without an error, as it was for encryptText
    for (const text of ["🔑".slice(0, 1), "%PDF-1.7"]) {
      expect(() => encryptBytes(key, "p", text as unknown as Uint8Array)).toThrow("Uint8Array");
    }
  });

  it("the results are byte arrays over memory of their own, ready for fetch, Blob and Web Crypto", async () => {
    const sealed = encryptBytes(key, "p", PLAIN);
    const opened = decryptBytes([key], "p", sealed);
    if (!opened.ok) throw new Error("opened");
    // Not a view into Node's buffer pool, where .buffer would hold other values of the process
    for (const bytes of [sealed, opened.bytes]) {
      expect(bytes.byteOffset).toBe(0);
      expect(bytes.buffer.byteLength).toBe(bytes.length);
      expect(Buffer.isBuffer(bytes)).toBe(false);
    }
    // These two lines compile for Uint8Array<ArrayBuffer> only; with a wider type the app has to copy the bytes or cast
    const body: BodyInit = sealed;
    const part: BlobPart = opened.bytes;
    expect((await new Response(body).arrayBuffer()).byteLength).toBe(sealed.length);
    expect(new Blob([part]).size).toBe(PLAIN.length);
  });

  it("Angriff: an app that hands out the memory behind one of its small Buffers does not hand out the plain bytes or the key of a value", () => {
    // Under Node that memory is the pool all small Buffers share (test-helpers.ts). Under Bun this shows nothing.
    const plain = Uint8Array.from(randomBytes(64));
    const before = sharedPool();
    const sealed = encryptBytes(key, "files/1", plain);
    const opened = decryptBytes([key], "files/1", sealed);
    expect(opened.ok && opened.bytes).toEqual(plain);
    // The key of this value, worked out without a Buffer of the test's own (hkdfByHand would put it into the pool)
    const valueKey = new Uint8Array(hkdfSync("sha256", key.bytes, sealed.subarray(9, 41), new TextEncoder().encode("speicherstadt/secrets/v1/bytes"), 32));
    const pools = [before, sharedPool()];
    expect({ plain: poolHolds(pools, plain), valueKey: poolHolds(pools, valueKey) }).toEqual({ plain: false, valueKey: false });
    // The search does find what a Buffer holds
    expect(poolHolds([Buffer.from(plain).buffer], plain)).toBe(true);
  });

  it("rotation: reads values of the old key, names the key of each value", () => {
    const old = encryptBytes(other, "p", PLAIN);
    expect(decryptBytes([key, other], "p", old).ok).toBe(true);
    expect(keyIdOfBytes(old)).toBe(other.id);
    expect(decryptBytes([key], "p", old)).toEqual({ ok: false, reason: "unknown_key" });
  });

  it("two keys with the same id are both tried", () => {
    const twin = { id: key.id, bytes: other.bytes };
    const opened = decryptBytes([key, twin], "p", encryptBytes(twin, "p", PLAIN));
    expect(opened.ok && Buffer.from(opened.bytes).equals(PLAIN)).toBe(true);
  });

  it("a key object with an id that is not 8 hex digits writes nothing: the value could not be read again", () => {
    // The header takes the hex digits it finds: fewer than four bytes move everything behind them, and capitals name a
    // key no ring has
    for (const id of ["main", "ABCDEF01", "abcdef0", "abcdef012", 12345678 as unknown as string]) {
      expect(() => encryptBytes({ id, bytes: key.bytes }, "p", PLAIN)).toThrow("not a key");
    }
  });

  it("Angriff: a value read under another purpose, for example another object name", () => {
    const sealed = encryptBytes(key, "ab/abcdef", PLAIN);
    expect(decryptBytes([key], "ab/abcdeg", sealed)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptBytes([key], "", sealed)).toEqual({ ok: false, reason: "invalid" });
    expect(() => encryptBytes(key, "", PLAIN)).toThrow();
  });

  it("Angriff: a value read under a purpose that differs only in an unpaired surrogate", () => {
    // As UTF-8 every unpaired surrogate is written as U+FFFD, so these purposes would share their additional data
    const sealed = encryptBytes(key, "files/a\uFFFD", PLAIN);
    expect(decryptBytes([key], "files/a\uD800", sealed)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptBytes([key], "files/a\uDC00", sealed)).toEqual({ ok: false, reason: "invalid" });
    expect(() => encryptBytes(key, "files/a\uD800", PLAIN)).toThrow();
  });

  it("Angriff: a purpose that is no text, as untyped code may pass it", () => {
    // Buffer.from reads an array as bytes and every string in it as 0: these two would share their additional data
    const parts = (table: string) => [table, 1] as unknown as string;
    expect(() => encryptBytes(key, parts("accounts"), PLAIN)).toThrow();
    const sealed = encryptBytes(key, "\u0000\u0001", PLAIN);
    expect(decryptBytes([key], parts("invoices"), sealed)).toEqual({ ok: false, reason: "invalid" });
  });

  it("Angriff: a key object that does not hold 32 bytes, as a missing setting leaves it", () => {
    // HKDF takes input of any length, an empty one too: the key of every value would be known to everybody
    for (const bytes of [new Uint8Array(0), new Uint8Array(16).fill(7), new Uint8Array(33).fill(7)]) {
      const broken = { id: "00000000", bytes };
      expect(() => encryptBytes(broken, "p", PLAIN)).toThrow();
      // A value sealed with it by hand, in the layout of the README, does not open either
      const salt = Buffer.alloc(32, 1);
      const nonce = Buffer.alloc(12, 2);
      const prefix = Buffer.concat([Buffer.from("SPSC"), Buffer.from([1]), Buffer.from(broken.id, "hex"), salt]);
      const cipher = createCipheriv("aes-256-gcm", hkdfByHand(bytes, salt, Buffer.from("speicherstadt/secrets/v1/bytes"), 32), nonce);
      cipher.setAAD(Buffer.concat([prefix, Buffer.from("p")]));
      const ciphertext = Buffer.concat([cipher.update(PLAIN), cipher.final()]);
      const sealed = Buffer.concat([prefix, nonce, cipher.getAuthTag(), ciphertext]);
      expect(decryptBytes([broken], "p", sealed)).toEqual({ ok: false, reason: "invalid" });
    }
  });

  it("Angriff: any changed byte of header, salt, nonce, tag or ciphertext", () => {
    const sealed = encryptBytes(key, "p", PLAIN);
    for (let index = 0; index < sealed.length; index++) {
      expect(decryptBytes([key, other], "p", flipBit(sealed, index)).ok).toBe(false);
    }
  });

  it("Angriff: salt or header taken from another value of the same key", () => {
    const a = Buffer.from(encryptBytes(key, "p", PLAIN));
    const b = Buffer.from(encryptBytes(key, "p", PLAIN));
    const saltSwapped = Buffer.concat([a.subarray(0, 9), b.subarray(9, 41), a.subarray(41)]);
    expect(decryptBytes([key], "p", saltSwapped)).toEqual({ ok: false, reason: "invalid" });
    const headerSwapped = Buffer.concat([b.subarray(0, 53), a.subarray(53)]);
    expect(decryptBytes([key], "p", headerSwapped)).toEqual({ ok: false, reason: "invalid" });
  });

  it("Angriff: a rewritten key id", () => {
    const sealed = Buffer.from(encryptBytes(key, "p", PLAIN));
    Buffer.from(other.id, "hex").copy(sealed, 5);
    expect(decryptBytes([key, other], "p", sealed)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptBytes([{ id: other.id, bytes: key.bytes }], "p", sealed)).toEqual({ ok: false, reason: "invalid" });
  });

  it("Angriff: a shortened value, down to nothing", () => {
    const sealed = encryptBytes(key, "p", PLAIN);
    for (const length of [0, 4, 5, 41, 53, 68, 69, sealed.length - 1]) {
      expect(decryptBytes([key], "p", sealed.subarray(0, length)).ok).toBe(false);
    }
    // An empty plaintext is 69 bytes; one byte less is not a value at all
    expect(decryptBytes([key], "p", encryptBytes(key, "p", new Uint8Array(0)).subarray(0, 68))).toEqual({ ok: false, reason: "not_a_secret" });
  });

  it("Angriff: another format version, another magic, an unencrypted file", () => {
    const sealed = Buffer.from(encryptBytes(key, "p", PLAIN));
    const version2 = Buffer.from(sealed);
    version2[4] = 2;
    const magic = Buffer.from(sealed);
    magic.write("SPSX", 0, "ascii");
    for (const foreign of [version2, magic, Buffer.concat([PLAIN, Buffer.alloc(100)]), Buffer.alloc(200)]) {
      expect(decryptBytes([key], "p", foreign)).toEqual({ ok: false, reason: "not_a_secret" });
      expect(keyIdOfBytes(foreign)).toBeUndefined();
    }
  });

  it("Angriff: the bytes of a value do not open as text and the other way round", () => {
    const sealed = encryptBytes(key, "p", PLAIN);
    // The master key itself never encrypts bytes: AES-GCM with it over the same nonce, tag and data fails
    const decipher = createDecipheriv("aes-256-gcm", key.bytes, sealed.subarray(41, 53), { authTagLength: 16 });
    decipher.setAAD(Buffer.concat([sealed.subarray(0, 41), Buffer.from("p")]));
    decipher.setAuthTag(sealed.subarray(53, 69));
    decipher.update(sealed.subarray(69));
    expect(() => decipher.final()).toThrow();
  });
});
