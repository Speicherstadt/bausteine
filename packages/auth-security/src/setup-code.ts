import { createHash, randomInt, timingSafeEqual } from "node:crypto";

/*
 * First-run setup code. Without it, whoever reaches a freshly started instance first could create the initial account
 * and take over the instance. The app generates it on startup (or reads it from configuration), logs it while no
 * account exists, and requires it when creating the first account.
 */

/** Omits ambiguous characters such as 0/O and 1/I */
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** Three blocks of four characters, e.g. "K7QX-M2RD-W9HP": 60 bits, easy to copy from logs */
export function createSetupCode(): string {
  return Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => ALPHABET[randomInt(ALPHABET.length)]).join("")).join("-");
}

const normalize = (code: string) => code.replace(/[\s-]/g, "").toUpperCase();
const digest = (code: string) => createHash("sha256").update(normalize(code)).digest();

/** Constant-time comparison; letter case, spaces, and dashes are ignored */
export function checkSetupCode(input: string | null | undefined, expected: string): boolean {
  if (!input || !normalize(expected)) return false;
  return timingSafeEqual(digest(input), digest(expected));
}
