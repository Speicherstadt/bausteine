/*
 * IP-Adressen lesen, vergleichen und einheitlich schreiben, ohne Abhängigkeit. IPv4 nur in Punktschreibweise mit vier
 * Dezimalzahlen (RFC 6943, Abschnitt 3.1.1: keine Kurzformen wie 127.1, keine Oktal- oder Hexzahlen). IPv6 nach RFC 4291,
 * Abschnitt 2.2, ausgegeben nach RFC 5952. Eine IPv4-Adresse in IPv6 (::ffff:a.b.c.d, RFC 4291, Abschnitt 2.5.5.2) gilt als
 * IPv4: Sonst hätte derselbe Client zwei Schreibweisen und damit zwei Zähler im Rate-Limit.
 */

export interface Ip {
  familie: 4 | 6;
  wert: bigint;
}

const BITS = { 4: 32, 6: 128 } as const;
const IPV4_IN_IPV6 = 0xffffn << 32n;

function liesIpv4(text: string): bigint | null {
  const teile = text.split(".");
  if (teile.length !== 4) return null;
  let wert = 0n;
  for (const teil of teile) {
    if (!/^(0|[1-9]\d{0,2})$/.test(teil) || Number(teil) > 255) return null;
    wert = (wert << 8n) | BigInt(teil);
  }
  return wert;
}

/** Gruppen zwischen Doppelpunkten; IPv4 in Punktschreibweise nur, wenn diese Gruppen das Ende der Adresse bilden */
function liesGruppen(text: string, amEnde: boolean): bigint[] | null {
  if (text === "") return [];
  const gruppen: bigint[] = [];
  const teile = text.split(":");
  for (const [i, teil] of teile.entries()) {
    if (amEnde && i === teile.length - 1 && teil.includes(".")) {
      const v4 = liesIpv4(teil);
      if (v4 === null) return null;
      gruppen.push(v4 >> 16n, v4 & 0xffffn);
    } else if (/^[0-9a-f]{1,4}$/i.test(teil)) {
      gruppen.push(BigInt(`0x${teil}`));
    } else {
      return null;
    }
  }
  return gruppen;
}

function liesIpv6(text: string): bigint | null {
  const ohneZone = text.replace(/%[^%]+$/, "");
  const doppel = ohneZone.split("::");
  if (doppel.length > 2) return null;
  const vorne = liesGruppen(doppel[0]!, doppel.length === 1);
  const hinten = doppel.length === 2 ? liesGruppen(doppel[1]!, true) : [];
  if (!vorne || !hinten) return null;
  const fehlend = 8 - vorne.length - hinten.length;
  if (doppel.length === 2 ? fehlend < 1 : fehlend !== 0) return null;
  return [...vorne, ...Array<bigint>(fehlend).fill(0n), ...hinten].reduce((wert, gruppe) => (wert << 16n) | gruppe, 0n);
}

/** Liest eine Adresse; eckige Klammern um IPv6 sind erlaubt. Null, wenn der Text keine gültige Adresse ist. */
export function liesIp(text: string): Ip | null {
  const t = text.trim().replace(/^\[(.*)\]$/, "$1");
  if (!t.includes(":")) {
    const wert = liesIpv4(t);
    return wert === null ? null : { familie: 4, wert };
  }
  const wert = liesIpv6(t);
  if (wert === null) return null;
  return wert >> 32n === 0xffffn ? { familie: 4, wert: wert ^ IPV4_IN_IPV6 } : { familie: 6, wert };
}

/** Eine Schreibweise je Adresse: IPv4 in Punktschreibweise, IPv6 nach RFC 5952 (klein, längste Nullfolge als ::) */
export function schreibeIp(ip: Ip): string {
  if (ip.familie === 4) return [24n, 16n, 8n, 0n].map((s) => String((ip.wert >> s) & 0xffn)).join(".");
  const gruppen = Array.from({ length: 8 }, (_, i) => (ip.wert >> BigInt(112 - i * 16)) & 0xffffn);
  let start = -1;
  let laenge = 0;
  for (let i = 0; i < 8; ) {
    let j = i;
    while (j < 8 && gruppen[j] === 0n) j++;
    if (j - i > laenge && j - i >= 2) [start, laenge] = [i, j - i];
    i = j === i ? i + 1 : j;
  }
  const hex = gruppen.map((g) => g.toString(16));
  if (start < 0) return hex.join(":");
  return `${hex.slice(0, start).join(":")}::${hex.slice(start + laenge).join(":")}`;
}

export interface Netz {
  familie: 4 | 6;
  wert: bigint;
  praefix: number;
}

/** Liest eine Adresse oder ein Netz in CIDR-Schreibweise ("10.0.0.0/8", "fd00::/8"). Wirft bei ungültiger Angabe. */
export function liesNetz(text: string): Netz {
  const teile = text.split("/");
  if (teile.length > 2) throw new Error(`Ungültiges Netz: ${text}`);
  const [adresse, praefixText] = teile;
  const ip = liesIp(adresse ?? "");
  if (!ip) throw new Error(`Keine gültige IP-Adresse: ${text}`);
  // Ein IPv4-Netz in IPv6-Schreibweise (::ffff:10.0.0.0/104) zählt als IPv4-Netz, wie die Adresse selbst
  const versatz = ip.familie === 4 && adresse!.includes(":") ? 96 : 0;
  const praefix = praefixText === undefined ? BITS[ip.familie] + versatz : Number(praefixText);
  if (!/^\d+$/.test(praefixText ?? "0") || praefix < versatz || praefix > BITS[ip.familie] + versatz) {
    throw new Error(`Ungültige Präfixlänge: ${text}`);
  }
  return { ...ip, praefix: praefix - versatz };
}

export function imNetz(ip: Ip, netz: Netz): boolean {
  if (ip.familie !== netz.familie) return false;
  const verschiebung = BigInt(BITS[netz.familie] - netz.praefix);
  return ip.wert >> verschiebung === netz.wert >> verschiebung;
}

/**
 * Schlüssel für ein Rate-Limit: IPv4 wie sie ist, IPv6 gekürzt auf ihr Netz, Standard /64. Ein Anschluss mit IPv6 hat
 * mindestens ein /64 und kann für jede Anfrage eine neue Adresse daraus nehmen. Better Auth zählt ebenso je /64.
 */
export function rateLimitSchluessel(adresse: string, ipv6Praefix = 64): string | null {
  if (!Number.isInteger(ipv6Praefix) || ipv6Praefix < 0 || ipv6Praefix > 128) throw new Error(`Ungültige Präfixlänge: ${ipv6Praefix}`);
  const ip = liesIp(adresse);
  if (!ip) return null;
  if (ip.familie === 4) return schreibeIp(ip);
  const rest = BigInt(128 - ipv6Praefix);
  return `${schreibeIp({ familie: 6, wert: (ip.wert >> rest) << rest })}/${ipv6Praefix}`;
}
