import type { PruefenAlleErgebnis, PruefenAlleOptionen } from "./dateispeicher.ts";

/** `pruefenAlle` für einen Speicher, der eine Datei einzeln prüfen kann; gleich für Dateisystem und S3 */
export function pruefenAlleMit(pruefen: (sha256: string) => Promise<"ok" | "fehlt" | "beschädigt">) {
  async function befundZu(sha256: string, nochGenutzt?: PruefenAlleOptionen["nochGenutzt"]) {
    let ergebnis: Awaited<ReturnType<typeof pruefen>>;
    try {
      ergebnis = await pruefen(sha256);
    } catch (error) {
      return { befund: "nicht lesbar" as const, ursache: (error as NodeJS.ErrnoException).code ?? String(error) };
    }
    if (ergebnis === "ok") return null;
    if (ergebnis === "fehlt" && nochGenutzt && !(await nochGenutzt(sha256))) return null;
    return { befund: ergebnis };
  }

  return async function pruefenAlle(
    hashes: Iterable<string>,
    { nochGenutzt, maxBefunde = Number.POSITIVE_INFINITY }: PruefenAlleOptionen = {},
  ): Promise<PruefenAlleErgebnis> {
    const ergebnis: PruefenAlleErgebnis = { dateien: 0, befundAnzahl: 0, befunde: [] };
    for (const sha256 of hashes) {
      ergebnis.dateien++;
      const befund = await befundZu(sha256, nochGenutzt);
      if (!befund) continue;
      ergebnis.befundAnzahl++;
      if (ergebnis.befunde.length < maxBefunde) ergebnis.befunde.push({ sha256, ...befund });
    }
    return ergebnis;
  };
}
