import { imNetz, type Ip, liesIp, liesNetz, type Netz, schreibeIp } from "./ip.ts";

export interface ClientIpOptionen {
  /** Vertraute Proxys als Adresse oder Netz, z. B. ["127.0.0.1", "10.0.0.0/8", "fd00::/8"]. Leer: der Header zählt nie. */
  vertrauteProxys: readonly string[];
  /** Header mit der Kette der Adressen; Standard "x-forwarded-for" */
  header?: string;
  /**
   * Höchstens so viele Proxys von rechts überspringen; Standard unbegrenzt. 1 heißt: Ist die Gegenstelle vertraut, gilt der
   * letzte Eintrag, auch wenn er selbst in einem vertrauten Netz liegt. Das braucht es, wenn vertraute Netze weit gefasst sind
   * (alle privaten Netze) und Clients selbst daraus kommen können: Sonst sähe ein Client im Heimnetz oder VPN wie ein weiterer
   * Proxy aus, und ein Wert, den er vor die Kette setzt, gälte.
   */
  hoechstensProxys?: number;
}

/**
 * Bestimmt die Adresse des Clients für Rate-Limits und Protokolle. X-Forwarded-For kann jeder Client selbst setzen; jeder
 * Proxy hängt die Adresse an, von der er die Anfrage bekam. Verlässlich sind also nur die Einträge, die ein vertrauter Proxy
 * angehängt hat. Gelesen wird deshalb von rechts: Ist die direkte Gegenstelle ein vertrauter Proxy, gilt der letzte Eintrag,
 * ist auch der vertraut, der davor, und so weiter. Die erste Adresse, die kein vertrauter Proxy ist, ist der Client.
 * Kommt die Anfrage nicht von einem vertrauten Proxy, zählt der Header gar nicht.
 *
 * Wer den Header unbesehen nimmt (better-auth mit ipAddressHeaders: ["x-forwarded-for"]), lässt einen Client, der die App
 * direkt erreicht, mit jeder Anfrage eine neue Adresse angeben und damit am Rate-Limit vorbei.
 */
export function erzeugeClientIp(optionen: ClientIpOptionen): (headers: Headers, gegenstelle: string | null | undefined) => string | null {
  const netze = optionen.vertrauteProxys.map(liesNetz);
  const header = optionen.header ?? "x-forwarded-for";
  const vertraut = (ip: Ip) => netze.some((netz: Netz) => imNetz(ip, netz));
  const grenze = optionen.hoechstensProxys ?? Number.POSITIVE_INFINITY;
  if (!(grenze >= 1)) throw new Error(`hoechstensProxys muss mindestens 1 sein: ${optionen.hoechstensProxys}`);

  return (headers, gegenstelle) => {
    let client = liesIp(gegenstelle ?? "");
    if (!client) return null;
    const kette = (headers.get(header) ?? "")
      .split(",")
      .map((eintrag) => eintrag.trim())
      .filter(Boolean);
    for (let sprung = 0; sprung < grenze && vertraut(client) && kette.length > 0; sprung++) {
      const davor = liesIp(ohnePort(kette.pop()!));
      // Ein vertrauter Proxy schreibt nur gültige Adressen; Unlesbares kann nur vom Client stammen
      if (!davor) return null;
      client = davor;
    }
    return schreibeIp(client);
  };
}

/** "1.2.3.4:5678" und "[::1]:80" ohne Port; eine nackte IPv6-Adresse bleibt, wie sie ist */
function ohnePort(eintrag: string): string {
  const klammer = /^\[([^\]]+)\](?::\d+)?$/.exec(eintrag);
  if (klammer) return klammer[1]!;
  const v4 = /^([\d.]+):\d+$/.exec(eintrag);
  return v4 ? v4[1]! : eintrag;
}
