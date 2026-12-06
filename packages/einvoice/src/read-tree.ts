import type { BasisPoints, Cents, Millis, PrecedingInvoice } from "./read-types.ts";

/** Failed to parse an e-invoice: invalid XML, not CII/UBL, missing mandatory field, or invalid amount */
export class EInvoiceParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EInvoiceParseError";
  }
}

// Credit note type codes per UNTDID 1001 allowed by EN 16931
export const CREDIT_NOTE_CODES = new Set(["81", "83", "261", "262", "296", "308", "381", "396", "420", "458", "532"]);

// ---------- Accessors for fast-xml-parser tree (namespace prefixes stripped) ----------

type Node = Record<string, unknown>;

export function all(node: unknown, ...path: string[]): unknown[] {
  let current: unknown[] = [node];
  for (const key of path) {
    current = current.flatMap((n) => {
      if (!n || typeof n !== "object" || Array.isArray(n)) return [];
      const value = (n as Node)[key];
      return value === undefined ? [] : Array.isArray(value) ? value : [value];
    });
  }
  return current;
}

export function one(node: unknown, ...path: string[]): unknown {
  return all(node, ...path)[0];
}

/** First path that returns a node (ZUGFeRD 1.0 uses different element names) */
export function first(node: unknown, ...paths: string[][]): unknown {
  for (const path of paths) {
    const found = one(node, ...path);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function text(node: unknown): string | undefined {
  const value = node && typeof node === "object" ? (node as Node)["#text"] : node;
  if (value === undefined || value === null || typeof value === "object") return undefined;
  const trimmed = String(value).trim();
  return trimmed === "" ? undefined : trimmed;
}

export function attr(node: unknown, name: string): string | undefined {
  return node && typeof node === "object" ? text((node as Node)[`@_${name}`]) : undefined;
}

/** All text nodes under a path, joined by newline; undefined if none */
export function textsAt(node: unknown, ...path: string[]): string | undefined {
  const texts = all(node, ...path).flatMap((found) => text(found) ?? []);
  return texts.length > 0 ? texts.join("\n") : undefined;
}

export function textAt(node: unknown, ...path: string[]): string | undefined {
  for (const found of all(node, ...path)) {
    const value = text(found);
    if (value !== undefined) return value;
  }
  return undefined;
}

// ---------- Numbers and dates ----------

/**
 * Decimal string → integer scaled by 10^-scale, without floating point.
 * exact: non-zero digits beyond scale throw an error; otherwise half-up rounding is applied.
 */
export function parseDecimal(value: string, scale: number, exact: boolean): number {
  const match = /^([+-])?(\d*)(?:\.(\d*))?$/.exec(value.trim());
  if (!match || (!match[2] && !match[3])) throw new EInvoiceParseError(`Invalid amount "${value}"`);
  const sign = match[1] === "-" ? -1 : 1;
  const fraction = match[3] ?? "";
  const kept = fraction.slice(0, scale).padEnd(scale, "0");
  const rest = fraction.slice(scale);
  if (exact && /[1-9]/.test(rest)) {
    throw new EInvoiceParseError(`Amount "${value}" has more than ${scale} decimal places`);
  }
  let result = Number(`${match[2] || "0"}${kept}`);
  if ((rest[0] ?? "0") >= "5") result += 1;
  if (!Number.isSafeInteger(result)) throw new EInvoiceParseError(`Amount "${value}" is too large`);
  return sign * result || 0;
}

export const cents = (value: string): Cents => parseDecimal(value, 2, true);
export const roundedCents = (value: string): Cents => parseDecimal(value, 2, false);
export const basisPoints = (value: string | undefined): BasisPoints => (value === undefined ? 0 : parseDecimal(value, 2, false));
export const millis = (value: string | undefined): Millis => (value === undefined ? 0 : parseDecimal(value, 3, false));

/** CII format 102 (YYYYMMDD) or ISO date → YYYY-MM-DD */
export function isoDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(value.trim());
  if (!match) return undefined;
  const [, year, month, day] = match;
  // Calendar-invalid dates such as Feb 30 are rejected
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (date.getUTCMonth() !== Number(month) - 1 || date.getUTCDate() !== Number(day)) return undefined;
  return `${year}-${month}-${day}`;
}

export function required<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new EInvoiceParseError(`Missing ${what} in e-invoice`);
  return value;
}

/** Amount in document currency when an element appears once per currency */
export function amountIn(nodes: unknown[], currency: string): string | undefined {
  const match = nodes.find((n) => attr(n, "currencyID") === currency) ?? nodes.find((n) => !attr(n, "currencyID")) ?? nodes[0];
  return text(match);
}

export const compact = (value: string | undefined) => value?.replace(/\s+/g, "").toUpperCase();

/** BG-3 without entries lacking a number; omitted when BG-3 is absent */
export function preceding(refs: { number: string | undefined; issueDate: string | undefined }[]): PrecedingInvoice[] | undefined {
  const found = refs.flatMap(({ number, issueDate }) => (number ? [{ number, ...(issueDate ? { issueDate } : {}) }] : []));
  return found.length > 0 ? found : undefined;
}
