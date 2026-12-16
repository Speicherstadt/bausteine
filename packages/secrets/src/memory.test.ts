import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { joined } from "./memory.ts";
import { poolHolds, sharedPool } from "./test-helpers.ts";

describe("Memory of its own", () => {
  it("joins the parts in their order, also views, Buffers and empty parts", () => {
    const padded = Uint8Array.from([9, 9, 3, 4, 9]);
    const whole = joined([Uint8Array.from([1, 2]), new Uint8Array(0), padded.subarray(2, 4), Buffer.from([5])]);
    expect(Array.from(whole)).toEqual([1, 2, 3, 4, 5]);
    expect(Array.from(joined([]))).toEqual([]);
  });

  it("Angriff: an app that hands out the memory behind one of its small Buffers does not hand out what was joined", () => {
    // Under Node that memory is the pool all small Buffers share (test-helpers.ts). Under Bun this shows nothing.
    const parts = [Uint8Array.from(randomBytes(20)), Uint8Array.from(randomBytes(20))];
    const before = sharedPool();
    const whole = joined(parts);
    expect(poolHolds([before, sharedPool()], whole)).toBe(false);
    // A byte array over an ArrayBuffer that holds nothing else, and no view of a part
    expect([Buffer.isBuffer(whole), whole.byteOffset, whole.buffer.byteLength]).toEqual([false, 0, 40]);
    parts[0]?.fill(0);
    expect(whole.subarray(0, 20).some((byte) => byte !== 0)).toBe(true);
  });
});
