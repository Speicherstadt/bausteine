# @speicherstadt/gobd-kern

Bausteine für unveränderbare Aufbewahrung nach GoBD, aus [Haben](https://github.com/Speicherstadt/haben) herausgelöst, damit auch andere Apps wie [Belegt](https://github.com/Speicherstadt/belegt) sie nutzen. Das Paket kennt keine App.

| Modul | Aufgabe |
| --- | --- |
| `@speicherstadt/gobd-kern/dateispeicher` | Dateien unter ihrem SHA-256 (`<verzeichnis>/ab/abcdef…`), atomar geschrieben, beim Lesen gegen den Hash geprüft; `pruefen` liest gestreamt und meldet „ok“, „fehlt“ oder „beschädigt“, `pruefenAlle` prüft einen ganzen Bestand nacheinander und zählt die Befunde, `auflisten` liefert den Speicher gestreamt, `restEntfernen` entfernt Reste abgebrochener Schreibvorgänge |
| `@speicherstadt/gobd-kern/dateityp` | Dateityp am Inhalt erkennen (PDF, JPEG, PNG, WebP, HEIC, XML) |
| `@speicherstadt/gobd-kern/pruefwert` | Prüfwert der Hash-Kette schreiben und lesen („Nr. 1234 · <SHA-256>“) |
| `@speicherstadt/gobd-kern/beschreibung` | `index.xml` nach dem Beschreibungsstandard der Finanzverwaltung (Datenträgerüberlassung, § 147 Abs. 6 AO) |
| `@speicherstadt/gobd-kern/verfahrensdoku` | Bausteine der Verfahrensdokumentation (GoBD Rz. 151 bis 155): Datenmodell mit Lücken, Schema der Angaben zum Betrieb, Texte zu dem, was dieses Paket leistet, und Markdown |
| `@speicherstadt/gobd-kern/sql` | SQL-Vorlage für Audit-Log als Hash-Kette, Siegel, Sperren gegen Ändern, Löschen und `TRUNCATE` und die Prüfung in Postgres |
| `@speicherstadt/gobd-kern/sperren` | Prüfen, ob die Sperren noch wirken: Trigger, eigene Funktionen und Standardwerte aus dem Katalog lesen und mit einem ausgelieferten Sollbestand vergleichen, dazu die Vorgabe `replica`, Zeilensicherheit, Regeln und fremde Objekte, die Aufrufe übernehmen können |

```ts
import { dateispeicher } from "@speicherstadt/gobd-kern/dateispeicher";

const speicher = dateispeicher({ verzeichnis: () => process.env.DOCUMENTS_DIR ?? "data", bezeichnung: "Belegdatei" });
const hash = await speicher.speichern(bytes);
const original = await speicher.laden(hash); // wirft, wenn die Datei verändert wurde
const { befundAnzahl, befunde } = await speicher.pruefenAlle(alleHashes, { maxBefunde: 100 });

const grenze = Date.now() - 24 * 60 * 60 * 1000;
for await (const eintrag of speicher.auflisten()) {
  if (eintrag.geaendert.getTime() > grenze) continue; // könnte gerade erst geschrieben werden
  if (eintrag.art === "datei" && !verweise.has(eintrag.sha256)) verwaist.push(eintrag); // die App entscheidet
  if (eintrag.art === "rest") await speicher.restEntfernen(eintrag.name);
}
```

`auflisten` nennt je Datei SHA-256, Größe in Bytes und letzte Änderung, je Rest (`<hash>.<12 hex>.tmp`, von `speichern` nach einem Abbruch vor dem Umbenennen hinterlassen) Name, Größe und letzte Änderung. Gelesen werden nur die Ordner mit zwei Hex-Zeichen und darin nur Namen, die zum Ordner passen; fremde Einträge, auch in der Wurzel (etwa ein Ordner `vorlagen`), Unterordner und Verknüpfungen übergeht es. Die Reihenfolge ist nicht festgelegt, was während des Laufs verschwindet, fehlt ohne Fehler. `restEntfernen` nimmt nur genau einen solchen Namen. Was verwaist ist und wie lange eine Schonfrist dauert, entscheidet die App; ein junger Rest kann zu einem laufenden `speichern` gehören. `speichern` lässt eine Datei, die schon unbeschädigt liegt, unberührt, auch ihre letzte Änderung: Wird ein verwaister Inhalt erneut gespeichert, schützt ihn die Schonfrist nicht. Beide Methoden gehören zur Schnittstelle `AuflistbarerDateispeicher`, die `dateispeicher()` liefert; `Dateispeicher` bleibt, wie sie war, damit eine eigene Umsetzung (etwa für S3) weiter passt.

## SQL-Vorlage

Ein neues Projekt übernimmt die Vorlage einmal in seine erste Migration (`drizzle-kit generate --custom`); danach gehört das SQL dem Projekt, eine Änderung wird eine neue Migration. Die Unveränderbarkeit hängt so an Triggern in Postgres und greift auch bei Fehlern im Code und bei SQL von Hand.

```ts
import { vorlageSql } from "@speicherstadt/gobd-kern/sql";

const sql = vorlageSql({ praefix: "belegt" }); // Anweisungen, getrennt mit „--> statement-breakpoint“
```

Danach meldet die Migration ihre Tabellen an:

| Aufruf | Wirkung |
| --- | --- |
| `SELECT belegt_audit_table('notizen', 'ciphertext')` | jede Änderung ins Audit-Log (ohne die genannten Spalten), `TRUNCATE` gesperrt |
| `SELECT belegt_seal_table('belege', 'locked_at')` | Entwurf änderbar; ab dem Setzen von `locked_at` gesperrt und versiegelt |
| `SELECT belegt_seal_table('eingaenge')` | jede Zeile ab dem Einfügen gesperrt und versiegelt |

Eine Transaktion setzt ihren Akteur mit `select set_config('belegt.actor', $1, true)` (`akteurEinstellung("belegt")`). Änderungen mit Eintrag im Audit-Log gehen nur unter READ COMMITTED. Die Zeitpunkte von Eintrag und Siegel setzen die Trigger selbst mit `now()`, nicht die Standardwerte der Spalten; ein Projekt mit einer älteren Vorlage legt dafür `<präfix>_audit_chain()` und `<präfix>_seal()` mit einer neuen Migration neu an. `belegt_integrity_problems(100)` liefert alle Befunde zu Kette, Kopf und Siegeln. Versiegelte Tabellen brauchen eine Spalte `id` vom Typ `uuid`; ein Siegel gilt einer Zeile, abhängige Zeilen bekommen ihr eigenes. Eine Anmeldung lässt sich nicht zurücknehmen.

Getrennte Rollen (die App darf Trigger nicht abschalten) richtet das Projekt selbst ein, wie Haben unter [Getrennte Datenbankrollen](https://haben.app/installation-konfiguration.html#getrennte-datenbankrollen).

## Sperren prüfen

`<präfix>_integrity_problems` prüft Kette und Siegel, aber nicht, ob die Trigger noch wirken: Ein Eigentümer oder Superuser kann einen Trigger abschalten oder löschen, eine Funktion ersetzen oder mit `session_replication_role = replica` alle normalen Trigger aussetzen. Das Modul liest dazu den Katalog und vergleicht ihn mit einem Sollbestand, den die App aus einer frisch migrierten Datenbank erzeugt und mit jeder Version ausliefert.

```ts
import { leseMomentaufnahme, leseSollbestand, vergleiche, type Leser } from "@speicherstadt/gobd-kern/sperren";

const leser: Leser = {
  // postgres.js: tx.unsafe nimmt nur seine eigenen Parametertypen, daher die Umwandlung der Werte
  transaktion: (lesen) => sql.begin("isolation level repeatable read read only", (tx) => lesen((text, werte = []) => tx.unsafe(text, werte as never[]))),
};
const optionen = { schema: "public", praefix: "belegt" };

// Generator, auf einer frisch migrierten Datenbank: Ergebnis als JSON zur App legen
const soll = await leseSollbestand(leser, { ...optionen, tabellen: versiegelteTabellen });
// Prüfung der laufenden Datenbank: die Tabellen aus dem Sollbestand, nie aus der geprüften Datenbank
const ist = await leseMomentaufnahme(leser, { ...optionen, tabellen: soll.sealedTables });
const { befunde, hinweise } = vergleiche(soll, ist, optionen.schema);
```

Zum Sollbestand gehören alle Trigger im Schema, ihre Funktionen und alle Funktionen `<präfix>_…` mit Hash über Rumpf und Definition, die Standardwerte der übergebenen Tabellen, die eingebauten Funktionen von PostgreSQL, die nicht fest eingebaut sind, und die Mitglieder der Erweiterungen. `tabellen` nennt die Tabellen, deren Standardwerte zählen, etwa die versiegelten, mit Schema wie `public.eingaenge`; im Generator darf es eine Funktion sein, die sie in derselben Transaktion abfragt. `pruefsumme(bestand)` bildet einen SHA-256 über einen Bestand ohne die eingebauten Funktionen, unabhängig von Reihenfolge und Formatierung; eine App kann so die Prüfsumme ihres ausgelieferten Sollbestands veröffentlichen und die des eigenen Bestands daneben zeigen. Befunde und Hinweise kommen als Daten (`art` und das betroffene Objekt), die Texte macht die App. Ein zusätzlicher Trigger ist nur ein Hinweis, auf `audit_log` und `audit_chain` aber ein Befund: Auf `audit_log` kann er Einträge vor dem Hashen ändern oder verwerfen, `audit_chain` hält den Kopf der Kette; ein Trigger aus dem Sollbestand, der fehlt, aus oder verändert ist, ist immer ein Befund. Zeilensicherheit, Policies und Regeln (`CREATE RULE`, außer der Abfrage `_RETURN` einer Sicht) im Schema sind immer Befunde, sie stehen nicht im Sollbestand: Eine Regel `ON INSERT TO audit_log DO INSTEAD NOTHING` verwirft jeden Eintrag ins Audit-Log, ohne dass die Kette bricht.

Grenzen ([#874](https://github.com/Speicherstadt/haben/pull/874)): Ein Trigger, der zwischendurch abgeschaltet und wieder eingeschaltet wurde, hinterlässt keinen Befund; was in der Zeit geändert wurde, zeigen höchstens Kette und Siegel, gegen einen Superuser nur ein außerhalb des Servers aufbewahrter Prüfwert (`pruefwert`). Eine Vorgabe `replica` aus `ALTER SYSTEM` bleibt verdeckt, wenn die prüfende Anmeldung die Rollenvorgabe `origin` hat; beides setzt nur ein Superuser. Den Sollbestand neu erzeugen, sobald sich die Hauptversion von PostgreSQL ändert: Die Ausgabe von `pg_get_functiondef` und `pg_get_expr` kann sich ändern, und die eingebauten Funktionen vergleicht die Prüfung nur auf der Hauptversion des Sollbestands.

## Verfahrensdokumentation

Jede App erzeugt ihre Verfahrensdokumentation aus dem eigenen Stand; gleich sind Form, Angaben zum Betrieb und der Teil zur Unveränderbarkeit. Das Dokument ist reines JSON (Titel, Stand mit Datum, Programm und Version, Abschnitte mit Absätzen, Liste und Lücken), eine Druckansicht stellt es direkt dar.

```ts
import { abschnitt, alsMarkdown, angabenAbsaetze, angabenZumBetrieb, kernAbschnitt, tagInDeutschland, verfahrensdoku } from "@speicherstadt/gobd-kern/verfahrensdoku";

const schema = angabenZumBetrieb.pick({ verantwortlich: true, datensicherung: true }); // was die App speichert
const angaben = schema.parse(eingabe);
const betrieb = angabenAbsaetze(angaben, ["verantwortlich", "datensicherung"]); // Absätze und Lücken
const doku = verfahrensdoku({
  titel: "Verfahrensdokumentation",
  stand: { datum: tagInDeutschland(new Date()), programm: "Archiv", version: "1.2.3" },
  abschnitte: [
    abschnitt("1. Allgemeine Beschreibung", { absaetze: ["…", ...betrieb.absaetze], luecken: betrieb.luecken }),
    kernAbschnitt("2. Unveränderbarkeit", { versiegelt: ["Dokumente ab dem Einfügen"], pruefwert, dateien: true, zugriff }),
  ],
});
doku.vollstaendig; // false, solange eine Lücke offen ist
const markdown = alsMarkdown(doku);
```

| Baustein | Inhalt |
| --- | --- |
| `verfahrensdoku`, `abschnitt` | Dokument zusammensetzen, leere Absätze fallen weg, Lücken werden gezählt |
| `ANGABEN_FELDER`, `angabenZumBetrieb` | Firma, Rechtsform, Anschrift, Verantwortliche, Datensicherung, Ort der Aufbewahrung, Papierbelege und Scannen, Betrieb des Servers, Ablage von Schlüsseln, Ergänzungen: Beschriftung, Hinweis, Lücke, Höchstlänge und Quelle je Feld, dazu das Zod-Schema |
| `fehlendeAngaben`, `angabenAbsaetze` | Lücken der leeren Felder; Angaben als Absätze „Beschriftung: Text“ |
| `KERN_TEXTE`, `kernAbschnitt`, `datenbankRollenText` | Texte zu Sperren, Audit-Log, Hash-Kette, Siegel, Prüfung, Prüfwert und Dateispeicher mit Randziffern der GoBD, nur was dieses Paket zusagt; dazu die wirksamen Rechte der Datenbankanmeldung |
| `alsMarkdown`, `markdownText`, `standText` | Ausgabe als CommonMark, Text aus Angaben maskiert |

Geheimnisse gehören nicht in das Dokument; die App gibt nur Namen, Rollen und Zeitpunkte hinein.

## Installieren

Nicht auf npm, sondern als Datei am Release `gobd-kern-vX.Y.Z` von [bausteine](https://github.com/Speicherstadt/bausteine/releases), das nach jedem Merge von selbst entsteht:

```sh
bun add https://github.com/Speicherstadt/bausteine/releases/download/gobd-kern-vX.Y.Z/gobd-kern.tgz
```

Das Paket enthält TypeScript-Quellen, für Bun und Bundler wie Vite. Ab 0.2.0 braucht es `zod` (Version 4) für das Schema der Angaben.
