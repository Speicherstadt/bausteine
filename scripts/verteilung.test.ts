import { describe, expect, it } from "vitest";
import {
  bunAddAufrufe,
  geaenderteDateien,
  neuesteReleases,
  paketJsonDurchsuchen,
  planen,
  prBeschreibung,
  prTitel,
  tagParsen,
  urlParsen,
  versionParsen,
  versionVergleichen,
} from "./verteilung.ts";

describe("versionParsen und versionVergleichen", () => {
  it("vergleicht SemVer numerisch statt lexikografisch", () => {
    expect(versionVergleichen(versionParsen("0.1.10")!, versionParsen("0.1.9")!)).toBeGreaterThan(0);
    expect(versionVergleichen(versionParsen("0.2.0")!, versionParsen("0.1.99")!)).toBeGreaterThan(0);
    expect(versionVergleichen(versionParsen("1.0.0")!, versionParsen("0.9.9")!)).toBeGreaterThan(0);
    expect(versionVergleichen(versionParsen("0.2.9")!, versionParsen("0.2.9")!)).toBe(0);
  });

  it("lehnt ungültige Versionen ab", () => {
    expect(versionParsen("0.1")).toBeNull();
    expect(versionParsen("v0.1.2")).toBeNull();
    expect(versionParsen("0.1.2-rc.1")).toBeNull();
  });
});

describe("tagParsen und urlParsen", () => {
  it("erkennt gültige Tags und Release-URLs dieses Repos", () => {
    expect(tagParsen("auth-sicherheit-v0.1.3")).toEqual({ paket: "auth-sicherheit", version: "0.1.3", semver: [0, 1, 3] });
    expect(urlParsen("https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.2.9/erechnung.tgz")).toEqual({
      paket: "erechnung",
      version: "0.2.9",
      tag: "erechnung-v0.2.9",
    });
  });

  it("Angriff: ignoriert fremde Repos, file:-Pfade, abweichende Dateinamen und manipulierte URLs", () => {
    expect(urlParsen("https://github.com/Speicherstadt/haben/releases/download/erechnung-v0.1.0/erechnung.tgz")).toBeNull();
    expect(urlParsen("file:../bausteine/packages/auth-sicherheit")).toBeNull();
    expect(urlParsen("https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.2.9/mail.tgz")).toBeNull();
    expect(urlParsen("https://evil.example/Speicherstadt/bausteine/releases/download/mail-v0.1.5/mail.tgz")).toBeNull();
    expect(urlParsen("https://github.com/Speicherstadt/bausteine/releases/download/mail-v0.1.5/mail.tgz?x=1")).toBeNull();
  });
});

describe("neuesteReleases", () => {
  it("wählt je Paket das höchste gültige Release und ignoriert Drafts, Prereleases und fehlende Assets", () => {
    const ergebnis = neuesteReleases([
      { tag_name: "erechnung-v0.2.9", assets: [{ name: "erechnung.tgz" }] },
      { tag_name: "erechnung-v0.2.10", assets: [{ name: "erechnung.tgz" }] },
      { tag_name: "erechnung-v0.2.11", draft: true, assets: [{ name: "erechnung.tgz" }] },
      { tag_name: "erechnung-v0.3.0", prerelease: true, assets: [{ name: "erechnung.tgz" }] },
      { tag_name: "erechnung-v0.2.12", assets: [] },
      { tag_name: "mail-v0.1.5", assets: [{ name: "mail.tgz" }] },
      { tag_name: "v1.0.0" },
    ]);
    expect(ergebnis).toEqual({
      erechnung: {
        paket: "erechnung",
        version: "0.2.10",
        tag: "erechnung-v0.2.10",
        url: "https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.2.10/erechnung.tgz",
      },
      mail: {
        paket: "mail",
        version: "0.1.5",
        tag: "mail-v0.1.5",
        url: "https://github.com/Speicherstadt/bausteine/releases/download/mail-v0.1.5/mail.tgz",
      },
    });
  });
});

describe("paketJsonDurchsuchen", () => {
  it("findet Bausteine in dependencies, devDependencies und optionalDependencies und ignoriert anderes", () => {
    const json = JSON.stringify({
      dependencies: {
        "@speicherstadt/auth-sicherheit": "https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.3/auth-sicherheit.tgz",
        hono: "^4.0.0",
      },
      devDependencies: {
        "@speicherstadt/mail": "https://github.com/Speicherstadt/bausteine/releases/download/mail-v0.1.5/mail.tgz",
      },
      optionalDependencies: {
        "@speicherstadt/erechnung": "file:../bausteine/packages/erechnung",
      },
    });
    expect(paketJsonDurchsuchen("apps/web/package.json", json)).toEqual([
      {
        datei: "apps/web/package.json",
        feld: "dependencies",
        name: "@speicherstadt/auth-sicherheit",
        paket: "auth-sicherheit",
        version: "0.1.3",
        url: "https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.3/auth-sicherheit.tgz",
      },
      {
        datei: "apps/web/package.json",
        feld: "devDependencies",
        name: "@speicherstadt/mail",
        paket: "mail",
        version: "0.1.5",
        url: "https://github.com/Speicherstadt/bausteine/releases/download/mail-v0.1.5/mail.tgz",
      },
    ]);
  });

  it("gibt bei kaputtem JSON eine leere Liste zurück", () => {
    expect(paketJsonDurchsuchen("package.json", "{kaputt")).toEqual([]);
  });
});

describe("planen und bunAddAufrufe", () => {
  const neueste = neuesteReleases([
    { tag_name: "auth-sicherheit-v0.1.4", assets: [{ name: "auth-sicherheit.tgz" }] },
    { tag_name: "erechnung-v0.3.10", assets: [{ name: "erechnung.tgz" }] },
    { tag_name: "mail-v0.1.5", assets: [{ name: "mail.tgz" }] },
  ]);

  it("plant nur echte Updates, verhindert Downgrades und markiert Nebenversion-Sprünge", () => {
    const funde = [
      ...paketJsonDurchsuchen(
        "apps/web/package.json",
        JSON.stringify({
          dependencies: {
            "@speicherstadt/auth-sicherheit": "https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.3/auth-sicherheit.tgz",
            "@speicherstadt/mail": "https://github.com/Speicherstadt/bausteine/releases/download/mail-v0.1.6/mail.tgz",
          },
        }),
      ),
      ...paketJsonDurchsuchen(
        "packages/dokumente/package.json",
        JSON.stringify({
          dependencies: {
            "@speicherstadt/erechnung": "https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.2.9/erechnung.tgz",
          },
        }),
      ),
    ];
    const plan = planen(funde, neueste);
    expect(plan).toEqual([
      {
        datei: "apps/web/package.json",
        feld: "dependencies",
        name: "@speicherstadt/auth-sicherheit",
        paket: "auth-sicherheit",
        alt: "0.1.3",
        neu: "0.1.4",
        tag: "auth-sicherheit-v0.1.4",
        url: "https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.4/auth-sicherheit.tgz",
        bricht: false,
      },
      {
        datei: "packages/dokumente/package.json",
        feld: "dependencies",
        name: "@speicherstadt/erechnung",
        paket: "erechnung",
        alt: "0.2.9",
        neu: "0.3.10",
        tag: "erechnung-v0.3.10",
        url: "https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.3.10/erechnung.tgz",
        bricht: true,
      },
    ]);
    expect(bunAddAufrufe(plan)).toEqual([
      {
        verzeichnis: "apps/web",
        feld: "dependencies",
        urls: ["https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.4/auth-sicherheit.tgz"],
      },
      {
        verzeichnis: "packages/dokumente",
        feld: "dependencies",
        urls: ["https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.3.10/erechnung.tgz"],
      },
    ]);
  });

  it("gruppiert mehrere Pakete im selben Verzeichnis und Wurzelverzeichnis als '.'", () => {
    const funde = paketJsonDurchsuchen(
      "package.json",
      JSON.stringify({
        dependencies: {
          "@speicherstadt/auth-sicherheit": "https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.3/auth-sicherheit.tgz",
          "@speicherstadt/erechnung": "https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.2.9/erechnung.tgz",
        },
      }),
    );
    expect(bunAddAufrufe(planen(funde, neueste))).toEqual([
      {
        verzeichnis: ".",
        feld: "dependencies",
        urls: [
          "https://github.com/Speicherstadt/bausteine/releases/download/auth-sicherheit-v0.1.4/auth-sicherheit.tgz",
          "https://github.com/Speicherstadt/bausteine/releases/download/erechnung-v0.3.10/erechnung.tgz",
        ],
      },
    ]);
  });
});

describe("prTitel und prBeschreibung", () => {
  const beispiel = (paket: string, alt: string, neu: string, bricht = false) => ({
    datei: "apps/web/package.json",
    feld: "dependencies" as const,
    name: `@speicherstadt/${paket}`,
    paket,
    alt,
    neu,
    tag: `${paket}-v${neu}`,
    url: `https://github.com/Speicherstadt/bausteine/releases/download/${paket}-v${neu}/${paket}.tgz`,
    bricht,
  });

  it("formuliert Titel nach PR-Regeln für ein, wenige und viele Pakete", () => {
    expect(prTitel([beispiel("erechnung", "0.2.8", "0.2.9")])).toBe("Bausteine: erechnung auf 0.2.9 aktualisieren");
    expect(prTitel([beispiel("mail", "0.1.4", "0.1.5"), beispiel("erechnung", "0.2.8", "0.2.9")])).toBe("Bausteine: erechnung, mail aktualisieren");
    expect(
      prTitel([
        beispiel("auth-grundlage", "0.1.6", "0.1.7"),
        beispiel("auth-sicherheit", "0.1.2", "0.1.3"),
        beispiel("erechnung", "0.2.8", "0.2.9"),
        beispiel("mail", "0.1.4", "0.1.5"),
      ]),
    ).toBe("Bausteine: 4 Pakete aktualisieren");
  });

  it("nennt alle Updates mit Release-Link und warnt bei neuer Nebenversion", () => {
    const text = prBeschreibung([beispiel("erechnung", "0.2.9", "0.3.10", true)]);
    expect(text).toContain("| `@speicherstadt/erechnung` | `0.2.9` | [`0.3.10`](https://github.com/Speicherstadt/bausteine/releases/tag/erechnung-v0.3.10) |");
    expect(text).toContain("Breaking Changes");
  });

  it("enthält keinen Breaking-Hinweis bei reinen Patch-Updates", () => {
    const text = prBeschreibung([beispiel("erechnung", "0.2.8", "0.2.9", false)]);
    expect(text).not.toContain("Breaking Changes");
  });
});

describe("geaenderteDateien", () => {
  const eintrag = (datei: string) => ({
    datei,
    feld: "dependencies" as const,
    name: "@speicherstadt/docs",
    paket: "docs",
    alt: "0.1.1",
    neu: "0.1.2",
    tag: "docs-v0.1.2",
    url: "https://example.org/docs.tgz",
    bricht: false,
  });
  const vorhanden =
    (...dateien: string[]) =>
    (datei: string) =>
      dateien.includes(datei);

  it("nimmt die Sperrdatei neben der package.json mit, sonst scheitert dort bun install --frozen-lockfile", () => {
    expect(geaenderteDateien([eintrag("website/package.json")], vorhanden("bun.lock", "website/bun.lock"))).toEqual([
      "website/package.json",
      "bun.lock",
      "website/bun.lock",
    ]);
  });

  it("nennt in einem Workspace nur die Sperrdatei an der Wurzel und jede Datei einmal", () => {
    const plan = [eintrag("package.json"), eintrag("apps/web/package.json"), eintrag("package.json")];
    expect(geaenderteDateien(plan, vorhanden("bun.lock"))).toEqual(["package.json", "apps/web/package.json", "bun.lock"]);
  });
});
