import { describe, expect, it } from "vitest";
import { errorText } from "./access.ts";

describe("Error text", () => {
  it("returns only the first line, truncated", () => {
    expect(errorText(new Error("Invalid login: 535\nC: AUTH PLAIN AGdlaGVpbQ=="))).toBe("Invalid login: 535");
    expect(errorText("x".repeat(400))).toHaveLength(300);
  });
});
