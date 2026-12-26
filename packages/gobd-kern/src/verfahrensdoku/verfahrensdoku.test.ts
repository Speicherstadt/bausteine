import { describe, expect, it } from "vitest";
import {
  ANGABE_NAMEN,
  ANGABEN_FELDER,
  abschnitt,
  alsMarkdown,
  angabenAbsaetze,
  angabenZumBetrieb,
  datenbankRollenText,
  fehlendeAngaben,
  kernAbschnitt,
  KERN_TEXTE,
  LEERE_ANGABEN,
  markdownText,
  PFLICHTANGABEN,
  tagInDeutschland,
  verfahrensdoku,
} from "./index.ts";

const stand = { datum: "2026-11-16", programm: "Programm", version: "1.2.3" };

describe("Datenmodell", () => {
  it("zählt Lücken und ist nur ohne Lücken vollständig", () => {
    const doku = verfahrensdoku({
      titel: "Verfahrensdokumentation",
      stand,
      abschnitte: [
        abschnitt("1. Allgemein", { absaetze: ["Text"], luecken: ["Anschrift", "Name"] }),
        abschnitt("2. System", { absaetze: ["x"], luecken: ["Ort"] }),
      ],
    });
    expect(doku.luecken).toBe(3);
    expect(doku.vollstaendig).toBe(false);
    expect(verfahrensdoku({ titel: "T", stand, abschnitte: [abschnitt("1.", { absaetze: ["a"] })] }).vollstaendig).toBe(true);
  });

  it("lässt leere Absätze, Listeneinträge und Lücken weg", () => {
    expect(abschnitt("A", { absaetze: ["eins", "", "  "], liste: ["", "x"], luecken: [""] })).toEqual({ titel: "A", absaetze: ["eins"], liste: ["x"] });
  });

  it("verlangt den Stand als Kalendertag", () => {
    expect(() => verfahrensdoku({ titel: "T", stand: { ...stand, datum: "16.11.2026" }, abschnitte: [] })).toThrow(/JJJJ-MM-TT/);
  });

  it("nimmt den Tag in Deutschland, nicht in UTC", () => {
    expect(tagInDeutschland(new Date("2026-12-31T23:30:00Z"))).toBe("2027-01-01");
  });

  it("ist reines JSON und übersteht den Weg zur Druckansicht unverändert", () => {
    const doku = verfahrensdoku({ titel: "T", stand, abschnitte: [abschnitt("1.", { absaetze: ["a"], liste: ["b"], luecken: ["c"] })] });
    expect(JSON.parse(JSON.stringify(doku))).toEqual(doku);
  });
});

describe("Angaben zum Betrieb", () => {
  it("hat zu jedem Feld Beschriftung, Hinweis, Quelle und außer den Ergänzungen eine Lücke", () => {
    for (const name of ANGABE_NAMEN) {
      const feld = ANGABEN_FELDER[name];
      expect(feld.label && feld.hinweis && feld.quelle, name).toBeTruthy();
      expect(Boolean(feld.luecke), name).toBe(name !== "ergaenzungen");
    }
    expect(PFLICHTANGABEN).not.toContain("ergaenzungen");
  });

  it("meldet leere und nur aus Leerzeichen bestehende Angaben als Lücke, in der Reihenfolge der Felder", () => {
    const luecken = fehlendeAngaben({ ...LEERE_ANGABEN, firma: "Muster GmbH", datensicherung: "   " }, [
      "firma",
      "datensicherung",
      "schluesselablage",
      "ergaenzungen",
    ]);
    expect(luecken).toEqual([ANGABEN_FELDER.datensicherung.luecke, ANGABEN_FELDER.schluesselablage.luecke]);
    expect(fehlendeAngaben(LEERE_ANGABEN)).toHaveLength(PFLICHTANGABEN.length);
  });

  it("prüft Länge und kürzt Leerzeichen; eine App nimmt mit pick nur ihre Felder", () => {
    expect(angabenZumBetrieb.parse({ ...LEERE_ANGABEN, firma: "  Muster  " }).firma).toBe("Muster");
    expect(angabenZumBetrieb.safeParse({ ...LEERE_ANGABEN, firma: "x".repeat(301) }).success).toBe(false);
    const teil = angabenZumBetrieb.pick({ datensicherung: true });
    expect(teil.parse({ datensicherung: "täglich", fremd: "weg" })).toEqual({ datensicherung: "täglich" });
  });

  it("macht aus Angaben Absätze mit Beschriftung, Ergänzungen an Leerzeilen geteilt", () => {
    const { absaetze, luecken } = angabenAbsaetze({ datensicherung: "Täglich auf NAS", ergaenzungen: "Erster.\n\nZweiter." }, [
      "datensicherung",
      "serverbetrieb",
      "ergaenzungen",
    ]);
    expect(absaetze).toEqual(["Datensicherung: Täglich auf NAS", "Erster.", "Zweiter."]);
    expect(luecken).toEqual([ANGABEN_FELDER.serverbetrieb.luecke]);
  });
});

describe("Textbausteine zum Kern", () => {
  it("nennt die Randziffern der GoBD, auf die sich die Zusagen stützen", () => {
    expect(KERN_TEXTE.unveraenderbarkeit).toMatch(/Rz\. 108 und 110/);
    expect(KERN_TEXTE.auditLog).toMatch(/Rz\. 59 und 111/);
    expect(KERN_TEXTE.siegel).toMatch(/Rz\. 58 und 107 bis 110/);
    expect(KERN_TEXTE.dateien).toMatch(/Rz\. 110/);
  });

  it("sagt ehrlich, dass die Kette Änderungen sichtbar macht, nicht verhindert", () => {
    expect(KERN_TEXTE.pruefung).toMatch(/verhindert keine Änderung/);
  });

  it("baut den Abschnitt mit Prüfwert, Befunden, Rollen und dem, was die App versiegelt", () => {
    const a = kernAbschnitt("Unveränderbarkeit", {
      versiegelt: ["festgeschriebene Rechnungen"],
      pruefwert: { seq: 42, hash: "a".repeat(64) },
      befunde: 0,
      dateien: true,
      zugriff: { anmeldung: "app", eingeschraenkt: true, probleme: [] },
    });
    expect(a.absaetze.join("\n")).toContain(`Nr. 42 · ${"a".repeat(64)}`);
    expect(a.absaetze).toContain("Die letzte Prüfung von Kette, Kopf und Siegeln fand keine Befunde.");
    expect(a.absaetze).toContain(KERN_TEXTE.dateien);
    expect(a.absaetze.join("\n")).toContain("„app“");
    expect(a.liste).toEqual(["Versiegelt: festgeschriebene Rechnungen"]);
    expect(a.luecken).toBeUndefined();
  });

  it("beschreibt Dokument und Abgleich nur für eine App, die über Dokumente versiegelt", () => {
    const mit = kernAbschnitt("U", { versiegelt: ["Belege"], dokumente: true }).absaetze;
    expect(mit).toContain(KERN_TEXTE.dokument);
    expect(mit.indexOf(KERN_TEXTE.dokument)).toBe(mit.findIndex((absatz) => absatz.startsWith(KERN_TEXTE.siegel)) + 1);
    expect(KERN_TEXTE.dokument).toMatch(/unabhängig vom heutigen Aufbau der Tabellen/);
    expect(KERN_TEXTE.dokument).toMatch(/Abgleich/);
  });

  it("beschreibt die Prüfung so, wie sie mit Dokumenten läuft: Siegel gegen Dokument, Tabellen gegen Dokument", () => {
    const mit = kernAbschnitt("U", { versiegelt: ["Belege"], dokumente: true, befunde: 2 }).absaetze;
    expect(mit).toContain(KERN_TEXTE.pruefungMitDokument);
    expect(mit).not.toContain(KERN_TEXTE.pruefung);
    expect(mit).toContain("Die letzte Prüfung von Kette, Kopf, Siegeln und Abgleich fand 2 Befunde.");
    expect(KERN_TEXTE.pruefungMitDokument).toMatch(/jedes Siegel aus seinem Dokument/);
    expect(KERN_TEXTE.pruefungMitDokument).toMatch(/verhindert keine Änderung/);
    const ohne = kernAbschnitt("U", { versiegelt: ["Belege"], befunde: 1 }).absaetze;
    expect(ohne).toContain(KERN_TEXTE.pruefung);
    expect(ohne).toContain("Die letzte Prüfung von Kette, Kopf und Siegeln fand einen Befund.");
  });

  it("beschreibt Dateien in einem Objektspeicher statt im Dateisystem, verschlüsselt mit einem eigenen Absatz", () => {
    const klar = kernAbschnitt("U", { versiegelt: [], dateien: true, objektspeicher: true }).absaetze;
    expect(klar).toContain(KERN_TEXTE.dateienObjektspeicher);
    expect(klar).not.toContain(KERN_TEXTE.dateien);
    expect(klar).not.toContain(KERN_TEXTE.dateienVerschluesselt);
    const geheim = kernAbschnitt("U", { versiegelt: [], dateien: true, objektspeicher: true, verschluesselt: true }).absaetze;
    expect(geheim.indexOf(KERN_TEXTE.dateienVerschluesselt)).toBe(geheim.indexOf(KERN_TEXTE.dateienObjektspeicher) + 1);
    expect(KERN_TEXTE.dateienObjektspeicher).toMatch(/Rz\. 110/);
    expect(KERN_TEXTE.dateienObjektspeicher).toMatch(/Versionierung, Object Lock/);
    expect(KERN_TEXTE.dateienVerschluesselt).toMatch(/Ohne den Schlüssel.*\(Rz\. 134\)/);
    expect(KERN_TEXTE.dateienObjektspeicher).not.toMatch(/unter ihrem SHA-256/);
    expect(kernAbschnitt("U", { versiegelt: [], objektspeicher: true, verschluesselt: true }).absaetze).not.toContain(KERN_TEXTE.dateienObjektspeicher);
  });

  it("verschlüsselt ist keine Umwandlung des Formats, belegt durch den SHA-256 der abgelegten Datei", () => {
    expect(KERN_TEXTE.dateienVerschluesselt).toMatch(/keine Umwandlung in ein anderes Format \(Rz\. 131, 133 und 135\)/);
    expect(KERN_TEXTE.dateienVerschluesselt).toMatch(/Byte für Byte der abgelegten, belegt durch ihren SHA-256 im Datensatz/);
    // Ob die abgelegte Datei die empfangene ist, belegt das Paket nicht; das sagt die App selbst
    expect(KERN_TEXTE.dateienVerschluesselt).not.toMatch(/empfangen|erzeugt|Ursprungsformat/);
  });

  // Der Absatz zu verschlüsselten Dateien (Rz. 134 und 135) gehört nur in die Doku einer App, die verschlüsselt
  it.each([
    ["Dateisystem", { dateien: true }],
    ["Dateisystem, ausdrücklich unverschlüsselt", { dateien: true, verschluesselt: false }],
    ["Bucket", { dateien: true, objektspeicher: true }],
  ])("%s: kein Wort von Verschlüsselung, Schlüssel oder Umwandlung des Formats", (_, stand) => {
    const absaetze = kernAbschnitt("U", { versiegelt: ["Belege"], ...stand }).absaetze;
    expect(absaetze).not.toContain(KERN_TEXTE.dateienVerschluesselt);
    expect(absaetze.join("\n")).not.toMatch(/Umwandlung|Rz\. 135|Ohne den Schlüssel/);
  });

  it.each([
    ["Dateisystem", { dateien: true, verschluesselt: true }],
    ["Bucket", { dateien: true, objektspeicher: true, verschluesselt: true }],
  ])("%s verschlüsselt: der Absatz steht genau einmal da", (_, stand) => {
    const absaetze = kernAbschnitt("U", { versiegelt: ["Belege"], ...stand }).absaetze;
    expect(absaetze.filter((absatz) => absatz === KERN_TEXTE.dateienVerschluesselt)).toHaveLength(1);
  });

  it("beschreibt verschlüsselte Dateien im Dateisystem unter Namen, die den Hash nicht verraten", () => {
    const geheim = kernAbschnitt("U", { versiegelt: [], dateien: true, verschluesselt: true }).absaetze;
    expect(geheim).toContain(KERN_TEXTE.dateienImDateisystem);
    expect(geheim).not.toContain(KERN_TEXTE.dateien);
    expect(geheim).not.toContain(KERN_TEXTE.dateienObjektspeicher);
    expect(geheim.indexOf(KERN_TEXTE.dateienVerschluesselt)).toBe(geheim.indexOf(KERN_TEXTE.dateienImDateisystem) + 1);
    expect(KERN_TEXTE.dateienImDateisystem).toMatch(/Rz\. 110/);
    expect(KERN_TEXTE.dateienImDateisystem).not.toMatch(/unter ihrem SHA-256/);
    // Derselbe Absatz für Dateisystem und Bucket
    expect(KERN_TEXTE.dateienVerschluesselt).not.toMatch(/Bucket|Objekt/);
    expect(kernAbschnitt("U", { versiegelt: [], dateien: true }).absaetze).not.toContain(KERN_TEXTE.dateienImDateisystem);
  });

  it("lässt Dokumente, Dateien, Rollen und Befunde weg, wenn die App sie nicht kennt", () => {
    const a = kernAbschnitt("U", { versiegelt: [] });
    expect(a.absaetze).not.toContain(KERN_TEXTE.dokument);
    expect(a.absaetze).not.toContain(KERN_TEXTE.dateien);
    expect(a.absaetze.join("\n")).not.toMatch(/Befund|meldet sich/);
    expect(a.liste).toBeUndefined();
  });

  it("nennt bei zu vielen Rechten die gefundenen Probleme und dass Rollen noch fehlen", () => {
    const text = datenbankRollenText({ anmeldung: "postgres", eingeschraenkt: false, probleme: ["Die Anmeldung kann Trigger anlegen."] });
    expect(text).toContain("mit mehr Rechten als nötig: Die Anmeldung kann Trigger anlegen.");
    expect(text).toContain("noch einzurichten");
  });
});

describe("Markdown", () => {
  it("gibt Titel, Stand, Abschnitte, Listen und Lücken aus", () => {
    const doku = verfahrensdoku({
      titel: "Verfahrensdokumentation",
      stand,
      abschnitte: [abschnitt("1. Allgemeine Beschreibung", { absaetze: ["Absatz eins.", "Absatz zwei."], liste: ["Punkt"], luecken: ["Anschrift"] })],
    });
    expect(alsMarkdown(doku)).toBe(
      [
        "# Verfahrensdokumentation",
        "",
        "Stand: 2026-11-16 · Programm 1.2.3 · unvollständig, 1 Angabe fehlt",
        "",
        "## 1\\. Allgemeine Beschreibung",
        "",
        "Absatz eins.",
        "",
        "Absatz zwei.",
        "",
        "- Punkt",
        "",
        "> **Fehlt:** Anschrift",
        "",
      ].join("\n"),
    );
  });

  it("nennt ein vollständiges Dokument vollständig", () => {
    expect(alsMarkdown(verfahrensdoku({ titel: "T", stand, abschnitte: [] }))).toContain("Programm 1.2.3 · vollständig");
  });

  it("maskiert Formatierung und HTML aus Angaben", () => {
    expect(markdownText("*fett* <script> # x")).toBe("\\*fett\\* \\<script\\> \\# x");
    expect(markdownText("- keine Liste\n1. keine Nummer\n---")).toBe("\\- keine Liste  \n1\\. keine Nummer  \n\\---");
  });

  it("Angriff: ein einzelnes CR beginnt auch eine Zeile, was dahinter steht, wird maskiert", () => {
    expect(markdownText("Titel\r===\r- Punkt\r\n1. Nummer")).toBe("Titel  \n\\===  \n\\- Punkt  \n1\\. Nummer");
  });

  it("macht aus Leerzeilen Absätze und aus Zeilenumbrüchen harte Umbrüche", () => {
    expect(markdownText("Musterstraße 1\n93047 Regensburg\n\n\nZweiter Absatz\n")).toBe("Musterstraße 1  \n93047 Regensburg\n\nZweiter Absatz");
  });
});
