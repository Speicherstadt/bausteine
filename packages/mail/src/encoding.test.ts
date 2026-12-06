import { describe, expect, it } from "vitest";
import { base64Text, headerValue } from "./encoding.ts";

const decode = (value: string) =>
  value
    .split("\r\n ")
    .map((word) => Buffer.from(word.slice(10, -2), "base64"))
    .reduce((a, b) => Buffer.concat([a, b]))
    .toString("utf8");

describe("Headers and body text", () => {
  it("leaves plain ASCII untouched", () => {
    expect(headerValue("Invoice 2026-17")).toBe("Invoice 2026-17");
  });

  it("encodes non-ASCII characters per RFC 2047 without splitting UTF-8 code points", () => {
    const text = "Größe ".repeat(20);
    const value = headerValue(text);
    for (const word of value.split("\r\n ")) {
      expect(word).toMatch(/^=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=$/);
      expect(word.length).toBeLessThanOrEqual(75);
      expect(Buffer.from(word.slice(10, -2), "base64").toString("utf8")).not.toContain("\uFFFD");
    }
    expect(decode(value)).toBe(text);
  });

  it("Angriff: line break in subject does not inject a new header", () => {
    expect(headerValue("Hello\r\nBcc: all@example.de")).toBe("Hello Bcc: all@example.de");
  });

  it("encodes text that looks like an encoded-word", () => {
    expect(decode(headerValue("=?UTF-8?B?eA==?="))).toBe("=?UTF-8?B?eA==?=");
  });

  it("encodes body text as Base64 in 76-char lines so a lone dot ends nothing", () => {
    const text = base64Text(`First line\n.\n${"x".repeat(200)}`);
    for (const line of text.split("\r\n")) expect(line.length).toBeLessThanOrEqual(76);
    expect(text.split("\r\n")).not.toContain(".");
    expect(Buffer.from(text.replace(/\r\n/g, ""), "base64").toString()).toBe(`First line\r\n.\r\n${"x".repeat(200)}`);
  });
});
