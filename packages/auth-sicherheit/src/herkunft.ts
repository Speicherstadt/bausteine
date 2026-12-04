export interface HerkunftOptionen {
  /** Origins der eigenen Seite, z. B. ["https://haben.example.de"]; Pfad und Schrägstrich am Ende zählen nicht */
  erlaubt: readonly string[];
  /**
   * Ohne Sec-Fetch-Site, Origin und Referer kommt die Anfrage nicht aus einem aktuellen Browser (curl, Skript, Server).
   * "erlauben" (Standard): Dann entscheidet allein die Anmeldung, ein fremder Browser schickt immer einen der Header mit.
   */
  ohneHerkunft?: "erlauben" | "ablehnen";
}

export type HerkunftErgebnis = { ok: true } | { ok: false; grund: string };

const LESEND = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Schutz vor Anfragen fremder Seiten (CSRF) für schreibende Anfragen, unabhängig vom Framework. Zuerst Sec-Fetch-Site: nur
 * "same-origin" gilt. "same-site" reicht nicht, weil dann eine Nachbar-Subdomain (andere Instanz, fremder Dienst unter
 * derselben Domain) das Sitzungscookie mit SameSite=Lax mitschicken könnte. Ohne Sec-Fetch-Site (ältere Browser) muss
 * Origin, ohne Origin der Referer auf eine erlaubte Herkunft zeigen. Ergänzt SameSite am Cookie, ersetzt es nicht.
 *
 * Quellen: Fetch Metadata Request Headers (W3C), OWASP Cross-Site Request Forgery Prevention Cheat Sheet.
 */
export function erzeugeHerkunftspruefung(optionen: HerkunftOptionen): (request: Request) => HerkunftErgebnis {
  const erlaubt = new Set(optionen.erlaubt.map((o) => new URL(o).origin));
  const passt = (url: string) => {
    try {
      return erlaubt.has(new URL(url).origin);
    } catch {
      return false;
    }
  };

  return (request) => {
    if (LESEND.has(request.method.toUpperCase())) return { ok: true };
    const site = request.headers.get("sec-fetch-site");
    if (site) return site === "same-origin" ? { ok: true } : { ok: false, grund: `Sec-Fetch-Site: ${site}` };
    const origin = request.headers.get("origin");
    // "null" schicken etwa Sandbox-Frames und Weiterleitungen über fremde Seiten; das ist nie die eigene Seite
    if (origin) return passt(origin) ? { ok: true } : { ok: false, grund: `Origin: ${origin}` };
    const referer = request.headers.get("referer");
    if (referer) return passt(referer) ? { ok: true } : { ok: false, grund: "Referer von fremder Seite" };
    return optionen.ohneHerkunft === "ablehnen" ? { ok: false, grund: "Herkunft unbekannt" } : { ok: true };
  };
}
