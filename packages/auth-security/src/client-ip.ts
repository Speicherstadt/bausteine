import { formatIp, type Ip, inNetwork, type Network, parseIp, parseNetwork } from "./ip.ts";

export interface ClientIpOptions {
  /** Trusted proxies as address or CIDR network, e.g. ["127.0.0.1", "10.0.0.0/8", "fd00::/8"]. Empty: header never counts. */
  trustedProxies: readonly string[];
  /** Header holding the address chain; defaults to "x-forwarded-for" */
  header?: string;
  /**
   * Maximum number of proxies to skip from the right; defaults to unlimited. 1 means: if the direct peer is trusted,
   * the rightmost entry wins even if it falls into a trusted network itself. Needed when trusted networks are broad
   * (all private ranges) and clients can come from there too: otherwise a client on a home LAN or VPN would look like
   * another proxy, making a value it prepended to the chain count.
   */
  maxProxies?: number;
}

/**
 * Determines the client address for rate limits and logs. Any client can set X-Forwarded-For; each proxy appends the
 * address it received the request from. Only entries appended by a trusted proxy are reliable. Reading from the right:
 * if the direct peer is a trusted proxy, take the last entry; if that is trusted too, take the one before it, and so on.
 * The first address that is not a trusted proxy is the client. If the request does not come from a trusted proxy, the
 * header is ignored completely.
 *
 * Trusting the header blindly (better-auth with ipAddressHeaders: ["x-forwarded-for"]) lets a client reaching the app
 * directly send a fresh address on every request and bypass the rate limit.
 */
export function createClientIp(options: ClientIpOptions): (headers: Headers, remoteAddress: string | null | undefined) => string | null {
  const networks = options.trustedProxies.map(parseNetwork);
  const header = options.header ?? "x-forwarded-for";
  const isTrusted = (ip: Ip) => networks.some((network: Network) => inNetwork(ip, network));
  const limit = options.maxProxies ?? Number.POSITIVE_INFINITY;
  if (!(limit >= 1)) throw new Error(`maxProxies must be at least 1: ${options.maxProxies}`);

  return (headers, remoteAddress) => {
    let client = parseIp(remoteAddress ?? "");
    if (!client) return null;
    const chain = (headers.get(header) ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    for (let hop = 0; hop < limit && isTrusted(client) && chain.length > 0; hop++) {
      const previous = parseIp(stripPort(chain.pop()!));
      // A trusted proxy only writes valid addresses; anything unparseable must have come from the client
      if (!previous) return null;
      client = previous;
    }
    return formatIp(client);
  };
}

/** Strips port from "1.2.3.4:5678" and "[::1]:80"; leaves a bare IPv6 address untouched */
function stripPort(entry: string): string {
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(entry);
  if (bracketed) return bracketed[1]!;
  const v4 = /^([\d.]+):\d+$/.exec(entry);
  return v4 ? v4[1]! : entry;
}
