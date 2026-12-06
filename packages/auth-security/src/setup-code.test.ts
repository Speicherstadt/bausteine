import { describe, expect, it } from "vitest";
import { checkSetupCode, createSetupCode } from "./setup-code.ts";

describe("Setup code", () => {
  it("generates three blocks without ambiguous characters", () => {
    const code = createSetupCode();
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(createSetupCode()).not.toBe(code);
  });

  it("matches case-insensitively and ignores dashes and spaces", () => {
    const code = "K7QX-M2RD-W9HP";
    expect(checkSetupCode(code, code)).toBe(true);
    expect(checkSetupCode("k7qxm2rdw9hp", code)).toBe(true);
    expect(checkSetupCode(" K7QX M2RD W9HP ", code)).toBe(true);
  });

  it("Angriff: wrong, empty, or missing code", () => {
    const code = "K7QX-M2RD-W9HP";
    expect(checkSetupCode("K7QX-M2RD-W9HQ", code)).toBe(false);
    expect(checkSetupCode("K7QX-M2RD", code)).toBe(false);
    expect(checkSetupCode("", code)).toBe(false);
    expect(checkSetupCode(null, code)).toBe(false);
    expect(checkSetupCode(undefined, code)).toBe(false);
  });

  it("Angriff: an empty configured code does not let everyone through", () => {
    expect(checkSetupCode("-", "")).toBe(false);
    expect(checkSetupCode(" ", " - ")).toBe(false);
  });
});
