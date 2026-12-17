import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decryptBytes, encryptBytes, keyIdOfBytes } from "./bytes.ts";
import { createCheckValue, verifyCheckValue } from "./check-value.ts";
import { parseKey } from "./key.ts";
import { KEY_BASE64, loadKeyFile, startsEnded } from "./test-helpers.ts";
import { decryptText, encryptText, keyIdOfText } from "./text.ts";

/** The id of KEY_BASE64 */
const OLD_ID = "630dcd29";
const NEW_BASE64 = Buffer.alloc(32, 0xfb).toString("base64");
const NEW_ID = "456a0498";
/** Two keys that share the id 6ac3909c: the first two of sha256("speicherstadt/secrets test key <n>") that do */
const TWINS = ["kzPdnDZqO8JhFhFhRxPynYYktOdfRDyj43ylO5pTnlw=", "a1Ar5+HjB29x6lHUYWMZSlTV3s7IpoFv7bws+PMw7DI="] as const;

let file: string;

beforeEach(async () => {
  file = join(await mkdtemp(join(tmpdir(), "secrets-")), "secret.key");
});
afterEach(async () => {
  await startsEnded();
  await rm(join(file, ".."), { recursive: true, force: true });
});

const idsOf = async () => (await loadKeyFile(file)).map((key) => key.id);

/** What loadKeyFile says about a file it refuses */
const refusal = (content: string | Uint8Array) =>
  writeFile(file, content, { mode: 0o600 })
    .then(() => loadKeyFile(file))
    .then(
      () => "no error",
      (error: Error) => error.message.replace(file, "<file>"),
    );

describe("Key file with several keys", () => {
  it("rotation: the first line is the current key, the lines below still open what they wrote", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    const before = await loadKeyFile(file);
    const stored = encryptText(before[0], "p", "x");
    // The operator puts the new key above the old one
    await writeFile(file, `${NEW_BASE64}\n${KEY_BASE64}\n`);
    const during = await loadKeyFile(file);
    expect(during.map((key) => key.id)).toEqual([NEW_ID, OLD_ID]);
    expect(decryptText(during, "p", stored)).toEqual({ ok: true, value: "x" });
    const renewed = encryptText(during[0], "p", "x");
    expect([keyIdOfText(stored), keyIdOfText(renewed)]).toEqual([OLD_ID, NEW_ID]);
    // After everything is encrypted again, the old line goes
    await writeFile(file, `${NEW_BASE64}\n`);
    const after = await loadKeyFile(file);
    expect(decryptText(after, "p", renewed)).toEqual({ ok: true, value: "x" });
  });

  it("a file that holds the new key only does not open what the old key wrote", async () => {
    const old = parseKey(KEY_BASE64);
    if (!old.ok) throw new Error("key");
    await writeFile(file, `${NEW_BASE64}\n`, { mode: 0o600 });
    expect(decryptText(await loadKeyFile(file), "p", encryptText(old.key, "p", "x"))).toEqual({ ok: false, reason: "unknown_key" });
  });

  it("a file with one line stays as it is", async () => {
    await writeFile(file, `${KEY_BASE64}\n`, { mode: 0o600 });
    const changed = (await stat(file)).mtimeMs;
    expect(await idsOf()).toEqual([OLD_ID]);
    expect(await readFile(file, "utf8")).toBe(`${KEY_BASE64}\n`);
    expect((await stat(file)).mtimeMs).toBe(changed);
  });

  it("empty lines and blanks around a key are skipped, with line ends of Windows too", async () => {
    await writeFile(file, `\n  ${NEW_BASE64}\t \r\n\r\n \n${KEY_BASE64}`, { mode: 0o600 });
    expect(await idsOf()).toEqual([NEW_ID, OLD_ID]);
    // base64url on one line, standard base64 on the next; the ring keeps the order of the lines
    await writeFile(file, `${Buffer.alloc(32, 0xfb).toString("base64url")}\r\n${TWINS[0]}\r\n${KEY_BASE64}\r\n`);
    expect(await idsOf()).toEqual([NEW_ID, "6ac3909c", OLD_ID]);
  });

  it("a byte order mark in front of the first key is skipped like the blanks around a key", async () => {
    // Editors on Windows write U+FEFF at the start of a file; trim() counts it as a blank
    await writeFile(file, `\uFEFF${NEW_BASE64}\r\n${KEY_BASE64}\r\n`, { mode: 0o600 });
    expect(await idsOf()).toEqual([NEW_ID, OLD_ID]);
  });

  it("Angriff: a damaged line is not dropped without a word, which would leave an old key missing", async () => {
    const damaged = [
      "not a key",
      Buffer.alloc(16).toString("base64"),
      // A key with a mistyped end, two keys on one line, and what other formats put between keys
      `${KEY_BASE64.slice(0, -2)}9=`,
      `${KEY_BASE64} ${KEY_BASE64}`,
      `${KEY_BASE64},`,
      "# old key",
      "-----BEGIN KEY-----",
      `old=${KEY_BASE64}`,
    ];
    for (const line of damaged) {
      const content = `${NEW_BASE64}\n${line}\n`;
      const message = await refusal(content);
      expect(message).toBe("<file>: line 2 is not a key (expected 32 bytes as base64 or base64url); the file is left untouched");
      expect(await readFile(file, "utf8")).toBe(content);
    }
    // The number is the one an editor shows, empty lines counted; a line may be a key with a typo and is never quoted
    expect(await refusal(`${NEW_BASE64}\n\n\r\n${KEY_BASE64.slice(0, -2)}9=\n`)).toBe(
      "<file>: line 4 is not a key (expected 32 bytes as base64 or base64url); the file is left untouched",
    );
    expect(await refusal(`not-a-key\n${KEY_BASE64}\n`)).toBe(
      "<file>: line 1 is not a key (expected 32 bytes as base64 or base64url); the file is left untouched",
    );
    // One line end the package does not know joins two lines into one that is no key
    expect(await refusal(`${NEW_BASE64}\r${KEY_BASE64}\n`)).toContain("line 1 is not a key");
  });

  // Decoded strictly, such a file would end the start with an error that names neither the file nor the line
  it.for([
    { what: "a byte that is no UTF-8 in front of the key", bytes: [Buffer.from([0xff]), Buffer.from(`${KEY_BASE64}\n`)], line: 1 },
    { what: "a character cut off at the end of the file", bytes: [Buffer.from(`${KEY_BASE64}\n`), Buffer.from([0xe2, 0x82])], line: 2 },
    { what: "UTF-16 with a byte order mark", bytes: [Buffer.from([0xff, 0xfe]), Buffer.from(`${KEY_BASE64}\n`, "utf16le")], line: 1 },
  ])("a key file with $what is refused for line $line, which is no key, like any other damaged line", async ({ bytes, line }) => {
    expect(await refusal(Buffer.concat(bytes))).toBe(
      `<file>: line ${line} is not a key (expected 32 bytes as base64 or base64url); the file is left untouched`,
    );
  });

  it("a key that stands twice is refused: most likely a rotation that put the old key on top again", async () => {
    expect(await refusal(`${KEY_BASE64}\n${NEW_BASE64}\n\n${KEY_BASE64}\n`)).toBe("<file>: line 4 repeats the key of line 1; the file is left untouched");
    // Both numbers are the ones an editor shows, the empty lines above the first key counted too
    expect(await refusal(`\n\n${KEY_BASE64}\n\n${NEW_BASE64}\n${KEY_BASE64}\n`)).toBe("<file>: line 6 repeats the key of line 3; the file is left untouched");
    // The same key in its other spelling
    expect(await refusal(`${NEW_BASE64}\n${Buffer.alloc(32, 0xfb).toString("base64url")}\n`)).toBe(
      "<file>: line 2 repeats the key of line 1; the file is left untouched",
    );
  });

  it("two keys that share an id are both kept and both tried, as in any other ring", async () => {
    await writeFile(file, `${TWINS[0]}\n${TWINS[1]}\n`, { mode: 0o600 });
    const keys = await loadKeyFile(file);
    expect(keys.map((key) => key.id)).toEqual(["6ac3909c", "6ac3909c"]);
    for (const key of keys) expect(decryptText(keys, "p", encryptText(key, "p", "x"))).toEqual({ ok: true, value: "x" });
  });

  // The rotation as the README gives it, with the one pair of keys for which the key id says nothing
  it("rotation between two keys that share an id: what the new key alone does not open is encrypted again before the old key goes", async () => {
    await writeFile(file, `${TWINS[1]}\n`, { mode: 0o600 });
    const [old] = await loadKeyFile(file);
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
    const stored = { text: encryptText(old, "p", "x"), bytes: encryptBytes(old, "o", pdf), check: createCheckValue(old, "store") };

    await writeFile(file, `${TWINS[0]}\n${TWINS[1]}\n`);
    const ring = await loadKeyFile(file);
    const [current] = ring;
    // By the id every value is of the current key already, the check value too
    expect([keyIdOfText(stored.text), keyIdOfBytes(stored.bytes), keyIdOfText(stored.check)]).toEqual([current.id, current.id, current.id]);
    // The new key alone tells: none of them opens, so all of them are still to do
    expect(decryptText([current], "p", stored.text)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptBytes([current], "o", stored.bytes)).toEqual({ ok: false, reason: "invalid" });
    expect(verifyCheckValue(ring, "store", stored.check)).toEqual({ ok: true, current: false });

    // Opened with the whole ring, encrypted with the new key
    const text = decryptText(ring, "p", stored.text);
    const bytes = decryptBytes(ring, "o", stored.bytes);
    if (!text.ok || !bytes.ok) throw new Error("the ring does not open what the old key wrote");
    const renewed = { text: encryptText(current, "p", text.value), bytes: encryptBytes(current, "o", bytes.bytes), check: createCheckValue(current, "store") };
    // Checked once more with the new key alone, before the old line is deleted
    expect(decryptText([current], "p", renewed.text)).toEqual({ ok: true, value: "x" });
    expect(decryptBytes([current], "o", renewed.bytes)).toEqual({ ok: true, bytes: pdf });
    expect(verifyCheckValue([current], "store", renewed.check)).toEqual({ ok: true, current: true });

    await writeFile(file, `${TWINS[0]}\n`);
    const after = await loadKeyFile(file);
    expect(decryptText(after, "p", renewed.text)).toEqual({ ok: true, value: "x" });
    expect(decryptBytes(after, "o", renewed.bytes)).toEqual({ ok: true, bytes: pdf });
    expect(verifyCheckValue(after, "store", renewed.check)).toEqual({ ok: true, current: true });
    // What a rotation by the key id would have left as it was is gone with the old key
    expect(decryptText(after, "p", stored.text)).toEqual({ ok: false, reason: "invalid" });
    expect(decryptBytes(after, "o", stored.bytes)).toEqual({ ok: false, reason: "invalid" });
  });
});
