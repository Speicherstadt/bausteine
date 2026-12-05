import { describe, expect, it } from "vitest";
import { fehlerText } from "./zugang.ts";

describe("Fehlertext", () => {
  it("gibt nur die erste Zeile weiter, gekürzt", () => {
    expect(fehlerText(new Error("Invalid login: 535\nC: AUTH PLAIN AGdlaGVpbQ=="))).toBe("Invalid login: 535");
    expect(fehlerText("x".repeat(400))).toHaveLength(300);
  });
});
