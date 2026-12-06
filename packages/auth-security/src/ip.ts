/*
 * Parse, compare, and canonically format IP addresses with zero dependencies. IPv4 only in dotted-decimal form with
 * four octets (RFC 6943, Section 3.1.1: no shorthands like 127.1, no octal or hex). IPv6 per RFC 4291, Section 2.2,
 * formatted per RFC 5952. An IPv4-mapped IPv6 address (::ffff:a.b.c.d, RFC 4291, Section 2.5.5.2) is treated as IPv4:
 * otherwise the same client would have two representations and two rate-limit buckets.
 */

export interface Ip {
  family: 4 | 6;
  value: bigint;
}

const BITS = { 4: 32, 6: 128 } as const;
const IPV4_MAPPED_PREFIX = 0xffffn << 32n;

function parseIpv4(text: string): bigint | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0n;
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part) || Number(part) > 255) return null;
    value = (value << 8n) | BigInt(part);
  }
  return value;
}

/** Colon-separated groups; dotted-decimal IPv4 is only allowed at the very end of the address */
function parseGroups(text: string, atEnd: boolean): bigint[] | null {
  if (text === "") return [];
  const groups: bigint[] = [];
  const parts = text.split(":");
  for (const [i, part] of parts.entries()) {
    if (atEnd && i === parts.length - 1 && part.includes(".")) {
      const v4 = parseIpv4(part);
      if (v4 === null) return null;
      groups.push(v4 >> 16n, v4 & 0xffffn);
    } else if (/^[0-9a-f]{1,4}$/i.test(part)) {
      groups.push(BigInt(`0x${part}`));
    } else {
      return null;
    }
  }
  return groups;
}

function parseIpv6(text: string): bigint | null {
  const withoutZone = text.replace(/%[^%]+$/, "");
  const halves = withoutZone.split("::");
  if (halves.length > 2) return null;
  const head = parseGroups(halves[0]!, halves.length === 1);
  const tail = halves.length === 2 ? parseGroups(halves[1]!, true) : [];
  if (!head || !tail) return null;
  const missing = 8 - head.length - tail.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  return [...head, ...Array<bigint>(missing).fill(0n), ...tail].reduce((value, group) => (value << 16n) | group, 0n);
}

/** Parses an IP address; square brackets around IPv6 are allowed. Returns null if the input is not a valid address. */
export function parseIp(text: string): Ip | null {
  const trimmed = text.trim().replace(/^\[(.*)\]$/, "$1");
  if (!trimmed.includes(":")) {
    const value = parseIpv4(trimmed);
    return value === null ? null : { family: 4, value };
  }
  const value = parseIpv6(trimmed);
  if (value === null) return null;
  return value >> 32n === 0xffffn ? { family: 4, value: value ^ IPV4_MAPPED_PREFIX } : { family: 6, value };
}

/** One canonical representation per address: dotted-decimal IPv4, IPv6 per RFC 5952 (lowercase, longest zero run as ::) */
export function formatIp(ip: Ip): string {
  if (ip.family === 4) return [24n, 16n, 8n, 0n].map((shift) => String((ip.value >> shift) & 0xffn)).join(".");
  const groups = Array.from({ length: 8 }, (_, i) => (ip.value >> BigInt(112 - i * 16)) & 0xffffn);
  let start = -1;
  let length = 0;
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && groups[j] === 0n) j++;
    if (j - i > length && j - i >= 2) [start, length] = [i, j - i];
    i = j === i ? i + 1 : j;
  }
  const hex = groups.map((g) => g.toString(16));
  if (start < 0) return hex.join(":");
  return `${hex.slice(0, start).join(":")}::${hex.slice(start + length).join(":")}`;
}

export interface Network {
  family: 4 | 6;
  value: bigint;
  prefix: number;
}

/** Parses an address or CIDR network ("10.0.0.0/8", "fd00::/8"). Throws on invalid input. */
export function parseNetwork(text: string): Network {
  const parts = text.split("/");
  if (parts.length > 2) throw new Error(`Invalid network: ${text}`);
  const [address, prefixText] = parts;
  const ip = parseIp(address ?? "");
  if (!ip) throw new Error(`Invalid IP address: ${text}`);
  // An IPv4 network written in IPv6 form (::ffff:10.0.0.0/104) counts as an IPv4 network, just like the address itself
  const offset = ip.family === 4 && address!.includes(":") ? 96 : 0;
  const prefix = prefixText === undefined ? BITS[ip.family] + offset : Number(prefixText);
  if (!/^\d+$/.test(prefixText ?? "0") || prefix < offset || prefix > BITS[ip.family] + offset) {
    throw new Error(`Invalid prefix length: ${text}`);
  }
  return { ...ip, prefix: prefix - offset };
}

export function inNetwork(ip: Ip, network: Network): boolean {
  if (ip.family !== network.family) return false;
  const shift = BigInt(BITS[network.family] - network.prefix);
  return ip.value >> shift === network.value >> shift;
}

/**
 * Rate-limit key: IPv4 as is, IPv6 truncated to its network prefix (default /64). Every IPv6 subscriber gets at least
 * a /64 and can pick a fresh address per request. Better Auth also groups by /64.
 */
export function rateLimitKey(address: string, ipv6Prefix = 64): string | null {
  if (!Number.isInteger(ipv6Prefix) || ipv6Prefix < 0 || ipv6Prefix > 128) throw new Error(`Invalid prefix length: ${ipv6Prefix}`);
  const ip = parseIp(address);
  if (!ip) return null;
  if (ip.family === 4) return formatIp(ip);
  const hostBits = BigInt(128 - ipv6Prefix);
  return `${formatIp({ family: 6, value: (ip.value >> hostBits) << hostBits })}/${ipv6Prefix}`;
}
