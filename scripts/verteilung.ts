/*
 * Reine Logik für die Verteilung neuer Bausteine-Releases an die Abnehmer-Repos, ohne Zugriff auf Dateien,
 * Prozesse oder GitHub. Analog zu werkbank/werkzeug/skills/verteilung.ts.
 */

export const REPO = "Speicherstadt/bausteine";
export const BRANCH = "bausteine/aktualisieren";

export type SemVer = readonly [major: number, minor: number, patch: number];

export type Release = {
  paket: string;
  version: string;
  tag: string;
  url: string;
};

export type GitHubRelease = {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets?: { name: string; browser_download_url?: string }[];
};

export type AbhaengigkeitsFeld = "dependencies" | "devDependencies" | "optionalDependencies";

const FELDER: readonly AbhaengigkeitsFeld[] = ["dependencies", "devDependencies", "optionalDependencies"];

export type Fund = {
  datei: string;
  feld: AbhaengigkeitsFeld;
  name: string;
  paket: string;
  version: string;
  url: string;
};

export type Aktualisierung = {
  datei: string;
  feld: AbhaengigkeitsFeld;
  name: string;
  paket: string;
  alt: string;
  neu: string;
  tag: string;
  url: string;
  bricht: boolean;
};

export type BunAddAufruf = {
  verzeichnis: string;
  feld: AbhaengigkeitsFeld;
  urls: string[];
};

/** Parst X.Y.Z streng als drei nicht-negative Ganzzahlen */
export function versionParsen(text: string): SemVer | null {
  const treffer = /^(\d+)\.(\d+)\.(\d+)$/.exec(text);
  if (!treffer) return null;
  return [Number(treffer[1]), Number(treffer[2]), Number(treffer[3])];
}

export function versionVergleichen(a: SemVer, b: SemVer): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

/** Parst einen Release-Tag wie `auth-sicherheit-v0.1.3` */
export function tagParsen(tag: string): { paket: string; version: string; semver: SemVer } | null {
  const treffer = /^([a-z0-9-]+)-v(\d+\.\d+\.\d+)$/.exec(tag);
  if (!treffer) return null;
  const semver = versionParsen(treffer[2]!);
  if (!semver) return null;
  return { paket: treffer[1]!, version: treffer[2]!, semver };
}

export function releaseUrl(paket: string, tag: string, repo = REPO): string {
  return `https://github.com/${repo}/releases/download/${tag}/${paket}.tgz`;
}

/**
 * Erkennt nur exakte Release-URLs aus diesem Repository (`<paket>-vX.Y.Z/<paket>.tgz`).
 * Fremde Hosts, `file:`-Pfade oder alte Haben-Releases werden ignoriert.
 */
export function urlParsen(url: string, repo = REPO): { paket: string; version: string; tag: string } | null {
  const praefix = `https://github.com/${repo}/releases/download/`;
  if (!url.startsWith(praefix)) return null;
  const rest = url.slice(praefix.length);
  const teile = rest.split("/");
  if (teile.length !== 2) return null;
  const [tag, datei] = teile;
  const geparst = tagParsen(tag!);
  if (!geparst || datei !== `${geparst.paket}.tgz`) return null;
  return { paket: geparst.paket, version: geparst.version, tag: tag! };
}

/** Ermittelt je Paket das höchste veröffentlichte Release (ohne Drafts/Prereleases, mit passendem .tgz-Asset) */
export function neuesteReleases(releases: GitHubRelease[], repo = REPO): Record<string, Release> {
  const ergebnis: Record<string, { release: Release; semver: SemVer }> = {};
  for (const eintrag of releases) {
    if (eintrag.draft || eintrag.prerelease) continue;
    const geparst = tagParsen(eintrag.tag_name);
    if (!geparst) continue;
    if (eintrag.assets && !eintrag.assets.some((asset) => asset.name === `${geparst.paket}.tgz`)) continue;
    const bisher = ergebnis[geparst.paket];
    if (!bisher || versionVergleichen(geparst.semver, bisher.semver) > 0) {
      ergebnis[geparst.paket] = {
        semver: geparst.semver,
        release: {
          paket: geparst.paket,
          version: geparst.version,
          tag: eintrag.tag_name,
          url: releaseUrl(geparst.paket, eintrag.tag_name, repo),
        },
      };
    }
  }
  return Object.fromEntries(Object.entries(ergebnis).map(([paket, eintrag]) => [paket, eintrag.release]));
}

/** Sucht in einer package.json nach eingebundenen Bausteine-Release-URLs */
export function paketJsonDurchsuchen(datei: string, inhalt: string, repo = REPO): Fund[] {
  let daten: unknown;
  try {
    daten = JSON.parse(inhalt);
  } catch {
    return [];
  }
  if (!daten || typeof daten !== "object") return [];
  const obj = daten as Record<string, unknown>;
  const funde: Fund[] = [];
  for (const feld of FELDER) {
    const abschnitt = obj[feld];
    if (!abschnitt || typeof abschnitt !== "object") continue;
    for (const [name, wert] of Object.entries(abschnitt as Record<string, unknown>)) {
      if (typeof wert !== "string") continue;
      const geparst = urlParsen(wert, repo);
      if (!geparst) continue;
      funde.push({ datei, feld, name, paket: geparst.paket, version: geparst.version, url: wert });
    }
  }
  return funde;
}

/** Plant nur echte Updates (höhere SemVer-Version); führt nie Downgrades aus */
export function planen(funde: Fund[], neueste: Record<string, Release>): Aktualisierung[] {
  const plan: Aktualisierung[] = [];
  for (const fund of funde) {
    const ziel = neueste[fund.paket];
    if (!ziel) continue;
    const altSemver = versionParsen(fund.version);
    const neuSemver = versionParsen(ziel.version);
    if (!altSemver || !neuSemver || versionVergleichen(neuSemver, altSemver) <= 0) continue;
    const bricht = neuSemver[0] !== altSemver[0] || neuSemver[1] !== altSemver[1];
    plan.push({
      datei: fund.datei,
      feld: fund.feld,
      name: fund.name,
      paket: fund.paket,
      alt: fund.version,
      neu: ziel.version,
      tag: ziel.tag,
      url: ziel.url,
      bricht,
    });
  }
  return plan.sort((a, b) => a.paket.localeCompare(b.paket) || a.datei.localeCompare(b.datei));
}

/** Gruppiert Updates je Verzeichnis und Abhängigkeitsfeld für möglichst wenige `bun add`-Aufrufe */
export function bunAddAufrufe(plan: Aktualisierung[]): BunAddAufruf[] {
  const gruppen = new Map<string, BunAddAufruf>();
  for (const eintrag of plan) {
    const trenner = eintrag.datei.lastIndexOf("/");
    const verzeichnis = trenner < 0 ? "." : eintrag.datei.slice(0, trenner);
    const schluessel = `${verzeichnis}\0${eintrag.feld}`;
    let gruppe = gruppen.get(schluessel);
    if (!gruppe) {
      gruppe = { verzeichnis, feld: eintrag.feld, urls: [] };
      gruppen.set(schluessel, gruppe);
    }
    if (!gruppe.urls.includes(eintrag.url)) gruppe.urls.push(eintrag.url);
  }
  return [...gruppen.values()];
}

/** Was `bun add` ändern kann: jede package.json und die Sperrdatei daneben, dazu die an der Wurzel (Workspaces) */
export function geaenderteDateien(plan: Aktualisierung[], vorhanden: (datei: string) => boolean): string[] {
  const dateien = [...new Set(plan.map((eintrag) => eintrag.datei))];
  const sperrdateien = new Set(["bun.lock", ...dateien.map((datei) => datei.replace(/package\.json$/, "bun.lock"))]);
  return [...dateien, ...[...sperrdateien].filter(vorhanden)];
}

/** Titel nach den PR-Regeln der Speicherstadt (`Bereich: was sich ändert`) */
export function prTitel(plan: Aktualisierung[]): string {
  const pakete = [...new Set(plan.map((eintrag) => eintrag.paket))].sort();
  if (pakete.length === 1) {
    const eintrag = plan[0]!;
    return `Bausteine: ${eintrag.paket} auf ${eintrag.neu} aktualisieren`;
  }
  if (pakete.length <= 3) return `Bausteine: ${pakete.join(", ")} aktualisieren`;
  return `Bausteine: ${pakete.length} Pakete aktualisieren`;
}

export function prBeschreibung(plan: Aktualisierung[], repo = REPO): string {
  const zeilen = [
    `Aktualisiert eingebundene Pakete aus [${repo}](https://github.com/${repo}) per \`bun add\` (inkl. \`bun.lock\`).`,
    "",
    "| Paket | Alt | Neu | Datei |",
    "| --- | --- | --- | --- |",
    ...plan.map(
      (eintrag) =>
        `| \`${eintrag.name}\` | \`${eintrag.alt}\` | [\`${eintrag.neu}\`](https://github.com/${repo}/releases/tag/${eintrag.tag}) | \`${eintrag.datei}\` |`,
    ),
  ];
  const brechend = [...new Set(plan.filter((eintrag) => eintrag.bricht).map((eintrag) => eintrag.paket))];
  if (brechend.length > 0) {
    zeilen.push(
      "",
      `Hinweis: Neue Haupt- oder Nebenversion bei ${brechend.map((name) => `\`${name}\``).join(", ")} — mögliche Breaking Changes vor dem Merge prüfen.`,
    );
  }
  zeilen.push("", `Automatisch erstellt durch \`scripts/verteilen.ts\` in [${repo}](https://github.com/${repo}).`);
  return zeilen.join("\n");
}
