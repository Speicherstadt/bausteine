# @speicherstadt/gobd-kern

Bausteine für unveränderbare Aufbewahrung nach GoBD, aus [Haben](https://github.com/Speicherstadt/haben) herausgelöst, damit auch andere Apps wie [Belegt](https://github.com/Speicherstadt/belegt) sie nutzen. Das Paket kennt keine App.

| Modul | Aufgabe |
| --- | --- |
| `@speicherstadt/gobd-kern/dateispeicher` | Dateien unter ihrem SHA-256 (`<verzeichnis>/ab/abcdef…`), wahlweise verschlüsselt (`<verzeichnis>/enc/<id>/ab/…`, wie im Bucket), atomar geschrieben, mit fsync (lehnt das System ihn ab, `EINVAL` oder `EBADF`, geht es ohne weiter) auf die Datei und jeden Ordner bis zur Wurzel, auch für eine Datei, die schon liegt, und einmal je Prozess auf jeden Ordner über der Wurzel, danach auf jeden über ihr, in dem ein Eintrag neu entsteht, beim Lesen gegen den Hash geprüft; `pruefen` liest unverschlüsselt gestreamt und meldet „ok“, „fehlt“ oder „beschädigt“, `pruefenAlle` prüft einen ganzen Bestand nacheinander und zählt die Befunde, `auflisten` liefert den Speicher gestreamt, `restEntfernen` entfernt Reste abgebrochener Schreibvorgänge, `inhalt` sagt, was im Verzeichnis liegt |
| `@speicherstadt/gobd-kern/objektspeicher` | Dieselben Zusagen in einem S3-kompatiblen Bucket, wahlweise verschlüsselt über Funktionen der App; dazu Zugang, Versionierung und Inhalt des Buckets prüfen |
| `@speicherstadt/gobd-kern/dateityp` | Dateityp am Inhalt erkennen (PDF, JPEG, PNG, WebP, HEIC, XML) |
| `@speicherstadt/gobd-kern/pruefwert` | Prüfwert der Hash-Kette schreiben und lesen („Nr. 1234 · <SHA-256>“) |
| `@speicherstadt/gobd-kern/beschreibung` | `index.xml` nach dem Beschreibungsstandard der Finanzverwaltung (Datenträgerüberlassung, § 147 Abs. 6 AO) |
| `@speicherstadt/gobd-kern/verfahrensdoku` | Bausteine der Verfahrensdokumentation (GoBD Rz. 151 bis 155): Datenmodell mit Lücken, Schema der Angaben zum Betrieb, Texte zu dem, was dieses Paket leistet, und Markdown |
| `@speicherstadt/gobd-kern/sql` | SQL-Vorlage für Audit-Log als Hash-Kette, Siegel über ein Dokument mit Formatversion, Sperren gegen Ändern, Löschen und `TRUNCATE`, die Prüfung samt Abgleich in Postgres und die Umstellung eines Bestands |
| `@speicherstadt/gobd-kern/sperren` | Prüfen, ob die Sperren noch wirken: Trigger, eigene Funktionen und Standardwerte aus dem Katalog lesen und mit einem ausgelieferten Sollbestand vergleichen, dazu die Vorgabe `replica`, Zeilensicherheit, Regeln, Rechte an Trigger-Funktionen und fremde Objekte, die Aufrufe übernehmen können |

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
  if (eintrag.art === "verschluesselt" && !namen.has(eintrag.name)) verwaist.push(eintrag); // namen: speicher.name je Verweis
  if (eintrag.art === "rest") await speicher.restEntfernen(eintrag.name);
}
// Später, unter der Sperre der App: nur entfernen, was die App nicht mehr nutzt und sich seit dem Auflisten nicht geändert hat
for (const eintrag of verwaist) {
  const name = eintrag.art === "datei" ? speicher.name(eintrag.sha256) : eintrag.name;
  if (await nochGenutzt(name)) continue; // die Datenbank der App, unter der Sperre
  const jetzt = await speicher.nachsehen(name);
  if (jetzt?.groesse === eintrag.groesse && jetzt.geaendert.getTime() === eintrag.geaendert.getTime()) await speicher.dateiEntfernen(name);
}
```

Unverschlüsselt nennt `auflisten` je Datei SHA-256, Größe in Bytes und letzte Änderung, je Rest (`<hash>.<12 hex>.tmp`, von `speichern` nach einem Abbruch vor dem Umbenennen hinterlassen) Name, Größe und letzte Änderung. Gelesen werden nur die Ordner mit zwei Hex-Zeichen und darin nur Namen, die zum Ordner passen; fremde Einträge, auch in der Wurzel (etwa ein Ordner `vorlagen`), Unterordner und Verknüpfungen übergeht es.

- Die Reihenfolge ist nicht festgelegt, was während des Laufs verschwindet, fehlt ohne Fehler.
- Was verwaist ist und wie lange eine Schonfrist dauert, entscheidet die App. `restEntfernen` nimmt nur genau den Namen eines Rests; ein junger Rest kann zu einem laufenden `speichern` gehören.
- Liegt eine Datei schon unbeschädigt, bleibt bei `speichern` und `rohSpeichern` ihr Inhalt, und ihre letzte Änderung wird jetzt: Ein erneut gespeicherter Inhalt fällt wieder unter die Schonfrist, und `nachsehen` zeigt das vor dem Entfernen. Lässt sich die Zeit nicht setzen, etwa weil die Datei einem anderen Nutzer gehört, werfen sie. Ob eine Datei noch gebraucht wird, sagt trotzdem unter der Sperre nur die App.
- `nachsehen` nennt den Eintrag zu einem Namen aus `name` oder `auflisten` wie dort, oder `undefined`, wenn dort keine Datei liegt oder ein Ordner unter dem Verzeichnis eine Verknüpfung ist, auch eine, die zur Datei führt. Damit sieht die App vor dem Entfernen nach, ob sich ein Eintrag seit dem Auflisten geändert hat.
- `dateiEntfernen` entfernt eine Datei unter ihrem Namen aus `name` oder `auflisten`, unverschlüsselt wie verschlüsselt, nur im eigenen Schema.
- `auflisten`, `nachsehen`, `dateiEntfernen` und `restEntfernen` gehören wie `name`, `inhalt`, `rohLaden` und `rohSpeichern` (unter [Verschlüsselung](#verschlüsselung)) zur Schnittstelle `AuflistbarerDateispeicher`, die `dateispeicher()` liefert. Was jeder Speicher unter dem SHA-256 kann, beschreibt `Speicher`: `Dateispeicher` ohne `pfad`.

`speichern` schreibt Dateien mit höchstens `0640` und legt fehlende Ordner, auch die Wurzel, mit höchstens `0750` an: Die Gruppe liest (etwa ein Backup), solange die umask es ihr nicht nimmt (mit 077 bleiben `0600` und `0700`); schreiben darf nur der Besitzer, denn wer in einen Ordner schreiben darf, kann die Dateien darin löschen oder ersetzen. Ein Ordner, den es schon gibt, behält seine Rechte; dort hält der Betreiber andere vom Schreiben ab.

## Objektspeicher (S3)

`objektspeicher` legt Dateien in einem S3-kompatiblen Bucket ab (AWS S3, Garage, Ceph, Hetzner, …), mit denselben Zusagen wie `dateispeicher`: unter dem SHA-256, nie überschrieben, beim Lesen gegen den Hash geprüft. Die Anfragen signiert er selbst mit AWS Signature Version 4 über `node:crypto` und `fetch`, ohne weitere Abhängigkeit; der S3-Client von Bun kann weder bedingt schreiben (`If-None-Match`) noch Einstellungen des Buckets wie die Versionierung lesen.

```ts
import { objektspeicher } from "@speicherstadt/gobd-kern/objektspeicher";

const speicher = objektspeicher({
  endpunkt: "https://s3.eu-central-1.amazonaws.com",
  region: "eu-central-1",
  bucket: "belege",
  zugang: { schluesselId, geheimnis },
  bezeichnung: "Belegdatei",
  verschluesselung, // optional, siehe Verschlüsselung
});
await speicher.zugangPruefen(); // beim Start: wirft mit dem Grund
if ((await speicher.versionierung()) !== "an") warnen("Ohne Versionierung lässt sich ein gelöschtes Objekt nicht zurückholen");
const hash = await speicher.speichern(bytes);
const original = await speicher.laden(hash);
```

| Option | Bedeutung |
| --- | --- |
| `endpunkt`, `region`, `bucket` | Adresse des Dienstes mit Schema, Region für die Signatur, wie der Dienst sie erwartet, Name des Buckets |
| `zugang` | `schluesselId`, `geheimnis` und für befristete Zugänge `sitzungstoken` |
| `adressierung` | `"pfad"` (Vorgabe, `<endpunkt>/<bucket>/…`) oder `"host"` (`<bucket>.<host>/…`) |
| `zeitlimit` | Millisekunden je Anfrage, Vorgabe 30 000 |
| `bezeichnung`, `verschluesselung`, `fetch` | Wort für Fehlermeldungen; Verschlüsselung der App; eigenes `fetch` für Tests |

`speichern` sieht erst nach (HEAD) und schreibt, wenn das Objekt nicht da ist, mit `If-None-Match: *` und `Content-MD5` (Pflicht unter Object Lock). Nicht jeder Dienst beachtet `If-None-Match` (Garage überschreibt); dort bleibt zwischen Nachsehen und Schreiben ein kurzes Fenster, in dem zwei gleichzeitige Aufrufe denselben Inhalt schreiben. Liegt schon eines, liest `speichern` es ganz und prüft es wie `dateispeicher`: Ein unbeschädigtes bleibt unberührt, ein beschädigtes oder fremdes ersetzt es (mit Versionierung bleibt es als älterer Stand). `laden` wirft bei einem fehlenden Objekt einen Fehler mit `code` „ENOENT“ wie das Dateisystem, `pruefen` meldet „fehlt“ (mit einem falschen Schlüssel wie bei einem beschädigten, siehe [Verschlüsselung](#verschlüsselung)); ein fehlender Bucket oder abgelehnte Zugangsdaten sind dagegen Fehler mit dem Code des Dienstes. Umleitungen folgt er nicht. Jede Datei geht in einer Anfrage und liegt beim Laden ganz im Speicher. Das Zeitlimit gilt bis zum letzten Byte der Antwort; für große Dateien (S3 nimmt in einer Anfrage bis 5 GiB) braucht es ein größeres.

**Rechte.** Der Zugang braucht `s3:GetObject`, `s3:PutObject` und `s3:DeleteObject` auf den Objekten, `s3:ListBucket` auf dem Bucket und für `versionierung` `s3:GetBucketVersioning`. Ohne `s3:ListBucket` antwortet AWS auf ein fehlendes Objekt mit 403 statt 404: `speichern` schreibt dann trotzdem, aber `laden` und `pruefen` werfen `AccessDenied` statt „ENOENT“ und „fehlt“, und `pruefenAlle` meldet „nicht lesbar“.

**Den Bucket abfragen.** `auflisten` liefert gestreamt die Objekte des eigenen Schemas mit Name, Größe, letzter Änderung und ETag (und wirft, wenn der Dienst ein Fortsetzungstoken wiederholt), unverschlüsselt auch den SHA-256. Anderes im Bucket übergeht es, auch das Prüfobjekt `gobd-kern-zugang`, das `zugangPruefen` schreibt, liest und mit dem erwarteten Inhalt vergleicht. `nachsehen` liefert einen Eintrag zu einem Namen, etwa um vor dem Entfernen unter einer Sperre zu prüfen, ob das Objekt noch dasselbe ist (gleicher ETag); `objektEntfernen` entfernt eines. Beide lehnen Namen außerhalb des eigenen Schemas mit einem Fehler ab. `speichern` lässt ein unbeschädigtes Objekt unberührt, auch ETag und letzte Änderung: Wird ein verwaister Inhalt erneut gespeichert, zeigen das weder `nachsehen` noch eine Schonfrist; ob ein Objekt noch gebraucht wird, sagt unter der Sperre nur die Datenbank der App. `versionierung` liest „an“, „ausgesetzt“ oder „aus“, „aus“ auch, wenn der Dienst keine Versionierung kennt und das so meldet (Garage); lehnt er die Abfrage ab, wirft sie. Ob ältere Stände bleiben (Versionierung, Object Lock), richtet der Betreiber am Bucket ein, nicht das Paket. `inhalt` liest die oberste Ebene und, liegt dort `enc/`, die Ebene darunter (siehe [Verschlüsselung](#verschlüsselung)); es urteilt nach den Präfixen `ab/` und `enc/<id>/`, gleich was darunter liegt, während das Dateisystem nur Dateien des Schemas zählt.

Getestet gegen [Garage](https://garagehq.deuxfleurs.fr), die Signatur gegen die Testfälle von [aws-c-auth](https://github.com/awslabs/aws-c-auth/tree/24bae874/tests/aws-signing-test-suite/v4).

## Verschlüsselung

Beide Speicher verschlüsseln wahlweise jede Datei, bevor sie sie ablegen. Das Paket hängt von keinem anderen der Speicherstadt ab; die App gibt die Kennung ihres Schlüssels und drei Funktionen hinein, etwa mit `@speicherstadt/secrets`:

```ts
import { createHmac } from "node:crypto";
import { dateispeicher, type Verschluesselung } from "@speicherstadt/gobd-kern/dateispeicher";
import { decryptBytes, encryptBytes } from "@speicherstadt/secrets/bytes";
import { deriveKey } from "@speicherstadt/secrets/derive";

const namen = deriveKey(schluessel, "belege-namen");
const verschluesselung: Verschluesselung = {
  id: schluessel.id, // die Dateien jedes Schlüssels liegen getrennt unter enc/<id>/
  name: (sha256) => createHmac("sha256", namen).update(sha256).digest("hex"), // 64 Hex-Zeichen, verrät den Hash nicht
  verschluesseln: (klartext, name) => encryptBytes(schluessel, name, klartext), // der ganze Name als Zweck
  entschluesseln: (chiffrat, name) => {
    const ergebnis = decryptBytes([schluessel], name, chiffrat);
    return ergebnis.ok ? ergebnis.bytes : undefined;
  },
};
const speicher = dateispeicher({ verzeichnis: () => "data", bezeichnung: "Belegdatei", verschluesselung });
```

Eine verschlüsselte Datei heißt `enc/<id>/ab/<name>`, in einem Ordner aus den ersten zwei Zeichen von `<name>` wie unverschlüsselt: im Dateisystem `<verzeichnis>/enc/<id>/ab/…`, im Bucket ein Objekt desselben Namens. `id` besteht aus `a-z0-9_-` und muss für jeden Schlüssel eine andere sein, wie die Schlüssel-ID aus `@speicherstadt/secrets`: Getrennt wird nach `id`, und unter derselben `id` hielte ein Speicher die Dateien eines anderen Schlüssels für seine eigenen und könnte sie als verwaist entfernen. `name` liefert 64 Hex-Zeichen in Kleinbuchstaben, etwa einen HMAC-SHA256. So erreichen Liste und Entfernen nur Namen in der Form eines Hashes, wie unverschlüsselt, auch wenn jemand nach dem Auflisten einen Ordner gegen eine Verknüpfung tauscht. `verschluesseln` und `entschluesseln` bekommen den ganzen Namen, im Beispiel als Zweck in den authentifizierten Daten. So ist die Datei im Dateisystem Byte für Byte das Objekt im Bucket. Verschlüsselt liest auch `pruefen` jede Datei ganz in den Speicher, denn sie geht nur ganz auf. Name und Inhalt verraten die Datei nicht, die Größe aber ihre Länge: Das Chiffrat ist um eine feste Zahl Bytes länger, und gleicher Inhalt behält seinen Namen.

`entschluesseln` gibt `undefined` zurück, wenn sich eine Datei nicht öffnen lässt: Eine veränderte, verschobene oder unter ihrem Namen mit anderem Schlüssel geschriebene meldet sich wie eine beschädigte. Ein falscher Schlüssel hat eine andere `id` und andere Namen, der Speicher findet darunter nichts. Fehlt eine Datei, während verschlüsselte Dateien nur unter anderen Kennungen liegen, meldet sie sich deshalb ebenso als beschädigt: `laden` wirft wie bei einer beschädigten, `pruefen` meldet „beschädigt“. Dafür sieht der Speicher bei jeder fehlenden Datei unter `enc` nach, bis zur ersten Datei unter der eigenen Kennung, im Bucket mit einer Liste; Reste zählen nicht, und lässt sich dort nichts lesen, bleibt es bei „fehlt“. `pruefenAlle` fragt `nochGenutzt` dann nicht. Liegt unter der eigenen Kennung schon eine Datei, fehlt eine fehlende weiter, auch mitten im Wechsel des Schlüssels. An den Rändern des Wechsels sieht der Speicher dagegen einen falschen Schlüssel: Das Ziel meldet vor seiner ersten Datei jede fehlende als beschädigt, die Quelle nach ihrer letzten ebenso; `speichern` schreibt trotzdem. Ein Befehl, der den Schlüssel wechselt, fragt das Ziel deshalb nach „ok“, nicht nach „fehlt“. Beim Start erkennt die App einen falschen Schlüssel mit `inhalt` oder einem Prüfwert (`@speicherstadt/secrets/check-value`). Dass die Dateien keinen eigenen Schlüssel bekommen, wie es `@speicherstadt/secrets` unter „Subkeys“ für große Speicher nahelegt, ist Sache der App: Mit dem Hauptschlüssel wechselt dann der ganze Bestand.

Jeder Speicher listet und entfernt nur die Dateien unter seiner `id`; die eines anderen Schlüssels und unverschlüsselte übergeht er, im Dateisystem auch Verknüpfungen, an `enc` und `enc/<id>` ebenso. `auflisten` nennt eine verschlüsselte Datei unter ihrem Namen (`art: "verschluesselt"` im Dateisystem), denn der Hash steht nicht darin; den Namen zu einem Hash nennt `name`, und `dateiEntfernen` (im Bucket `objektEntfernen`) entfernt sie unter ihrem Namen. Ein Rest heißt verschlüsselt `enc/<id>/ab/….<12 hex>.tmp`. `inhalt` sagt, ob unverschlüsselte Dateien liegen und unter welchen Schlüsseln verschlüsselte (`{ unverschluesselt: true, verschluesselt: ["1a2b3c4d"] }`), gleich mit welcher Verschlüsselung der Speicher arbeitet: Eine falsche Einstellung, ein gemischter oder halb umgeschlüsselter Bestand fällt so beim Start auf.

Ein Bestand zieht so um:

- mit einem Werkzeug wie rclone oder einem für S3: Byte für Byte unter demselben Namen, ohne Schlüssel, verschlüsselt wie unverschlüsselt (unter `ab/abcdef…`);
- mit `rohLaden` → `rohSpeichern`: unter demselben Schlüssel oder ohne, Byte für Byte und geprüft, zwischen Dateisystem und Bucket in beide Richtungen. `rohLaden` prüft wie `laden`, auch gegen einen falschen Schlüssel; `rohSpeichern` schreibt nur Bytes, die sich mit dem Schlüssel unter dem Namen öffnen lassen und deren Inhalt genau diesen Namen hat, und lässt bei einer unbeschädigten Datei den Inhalt, erneuert aber wie `speichern` ihre letzte Änderung. Namen anderer Schlüssel und Reste lehnen beide ab;
- mit `laden` → `speichern`: zwischen allen Formen, auch zwischen zwei Schlüsseln; dabei wird jede Datei neu verschlüsselt.

```ts
for await (const eintrag of quelle.auflisten()) { // quelle: dateispeicher; aus dem Bucket genügt eintrag.name
  if (eintrag.art === "rest") continue;
  const name = eintrag.art === "datei" ? quelle.name(eintrag.sha256) : eintrag.name;
  await ziel.rohSpeichern(name, await quelle.rohLaden(name));
}
```

Wer von den Hashes der App ausgeht, nimmt `quelle.name(hash)`. Mit einem falschen Schlüssel findet `auflisten` nichts; ob unter der `id` der Quelle Dateien liegen, sagt vorher `quelle.inhalt()`.

## SQL-Vorlage

Ein neues Projekt übernimmt die Vorlage einmal in seine erste Migration (`drizzle-kit generate --custom`); danach gehört das SQL dem Projekt, eine Änderung wird eine neue Migration. Die Unveränderbarkeit hängt so an Triggern in Postgres und greift auch bei Fehlern im Code und bei SQL von Hand.

```ts
import { vorlageSql } from "@speicherstadt/gobd-kern/sql";

const sql = vorlageSql({ praefix: "belegt" }); // Anweisungen, getrennt mit „--> statement-breakpoint“
```

`schema` (ohne Angabe `public`) nimmt Tabellen und Funktionen der Vorlage auf; das Projekt legt es vorher an. Angemeldete Tabellen dürfen in einem anderen Schema liegen. Die Prüfung der Sperren liest nur ein Schema (`optionen.schema`), jedes weitere braucht eine eigene.

Danach meldet die Migration ihre Tabellen an:

| Aufruf | Wirkung |
| --- | --- |
| `SELECT belegt_audit_table('notizen', 'ciphertext')` | jede Änderung ins Audit-Log (ohne die genannten Spalten), `TRUNCATE` gesperrt |
| `SELECT belegt_seal_table('belege', 'locked_at')` | Entwurf änderbar; ab dem Setzen von `locked_at` gesperrt und versiegelt |
| `SELECT belegt_seal_table('eingaenge')` | jede Zeile ab dem Einfügen gesperrt und versiegelt |
| `SELECT belegt_seal_table('rechnungen', 'locked_at', 'belegt_doc_rechnung')` | wie `belege`, mit eigener Dokumentfunktion, etwa für Kindzeilen |

Eine Transaktion setzt ihren Akteur mit `select set_config('belegt.actor', $1, true)` (`akteurEinstellung("belegt")`). Änderungen mit Eintrag im Audit-Log gehen nur unter READ COMMITTED. Die Zeitpunkte von Eintrag und Siegel setzen die Trigger selbst beim Schreiben mit `clock_timestamp()`, nicht die Standardwerte der Spalten und nicht `now()`, der Beginn der Transaktion; im Audit-Log steigt der Zeitpunkt so mit `seq`, in den Siegeln mit `id`, solange die Uhr des Servers nicht zurückspringt. Die Werte der Zeile hält das Audit-Log in fester Textform fest, unabhängig von Einstellungen der Sitzung wie `TimeZone`, `extra_float_digits` oder `lc_monetary`; Zeitstempel mit Zeitzone stehen dort in UTC. Ein Projekt mit einer älteren Vorlage bekommt beides mit der Umstellung unter „Bestand überführen“, ältere Einträge bleiben, wie sie sind. `belegt_integrity_problems(100)` liefert alle Befunde zu Kette, Kopf, Siegeln und Abgleich. Scheitert sie an einer Zeile, etwa an einem `jsonb`, das für den Stack zu tief ist, oder an `\u0000` in einer `json`-Spalte, ist das deren Befund („Prüfung der Zeile scheitert: …“, in der Kette „Prüfung des Eintrags scheitert: …“), und sie prüft weiter; an den Formaten ist es ein Befund für alle („Prüfung der Formate scheitert: …“). Eine solche Zeile schreiben kann, wer die Tabelle schreiben darf. Zeile für Zeile dauert die Prüfung länger, ein `statement_timeout` kann sie dann abbrechen. Versiegelte Tabellen brauchen eine Spalte `id` vom Typ `uuid` und einen Namen von höchstens 57 Bytes (ohne Spalte zum Festschreiben 60), sonst fielen ihre Trigger unter einem Namen zusammen. Eine Anmeldung lässt sich nicht zurücknehmen. Die Vorlage braucht PostgreSQL ab 16.

Jede Funktion der Vorlage läuft mit festem Suchpfad (`search_path = pg_catalog, pg_temp`) und nennt Tabellen und Funktionen mit Schema, sonst überdeckte eine temporäre Tabelle der App wie `audit_log` die der Vorlage.

Getrennte Rollen (die App darf Trigger nicht abschalten) richtet das Projekt selbst ein, wie Haben unter [Getrennte Datenbankrollen](https://haben.app/installation-konfiguration.html#getrennte-datenbankrollen). `<präfix>_audit()`, `<präfix>_audit_chain_head()` und `<präfix>_seal()` schreiben mit den Rechten des Eigentümers; die Rolle der App braucht auf `audit_log`, `audit_chain`, `seals`, `seal_formats`, `seal_documents` und `seal_contents` nur `SELECT`, für die Prüfung, und kann so keinen Eintrag schreiben, zu dem es keine Änderung an einer angemeldeten Tabelle gibt. Nur wer Inhalte aus Kindzeilen ablegt, braucht `INSERT` auf `seal_contents`. Ausführen, also an eine Tabelle hängen, darf die drei nur der Eigentümer; Tabellen anmelden kann damit nur er, die Rolle der Migration. `EXECUTE` daran bekommt die App auch nicht über `GRANT EXECUTE ON ALL FUNCTIONS`; die Prüfung der Sperren meldet es.

### Dokument und Format

Versiegelt wird nicht die Zeile, sondern ein **Dokument**: ein JSON-Text mit festen Feldnamen, den eine Dokumentfunktion beim Festschreiben aus den Tabellen baut, mit fester Zeitzone und festem Datumsstil, unabhängig von der Sitzung. Er liegt nur anhängbar in `seal_documents`, und das Siegel (`seals.digest`) ist der SHA-256 über genau diesen Text. Das Siegel lässt sich so nachrechnen, ohne das heutige Schema zu kennen; eine Spalte oder Tabelle umzubenennen bricht es nicht. Eine **Art** heißt wie ihre Tabelle bei der Anmeldung und behält diesen Namen (`seals.table_name`), auch wenn die Tabelle später anders heißt.

- **Format:** `seal_formats` zählt je Art die Formate ab 1 und nennt zu jedem die Dokumentfunktion; ein Siegel trägt das Format, mit dem es entstand (`seals.format`). Ein Feld, das neu geschützt sein soll, braucht ein neues Format, ältere Siegel behalten ihres. Was ein Format gegenüber dem vorigen neu liest, hält `seal_formats.new_fields` fest (unten unter „Später gelesene Felder“).
- **Standard:** Ohne eigene Funktion ist die Zeile das Dokument, jede Spalte ein Feld unter ihrem Namen beim Anlegen des Formats. Die Funktion `<präfix>_doc_<art>_<format>` legt der Kern mit `BEGIN ATOMIC` an: Sie folgt dem Umbenennen, die Feldnamen bleiben. Passt der Name nicht in die 63 Bytes von Postgres, steht statt der Art der Anfang ihres SHA-256; `seal_formats.builder` nennt ihn.
- **Eigene Dokumentfunktion:** `<präfix>_…(uuid) RETURNS jsonb` im Schema der Vorlage, mit `BEGIN ATOMIC`, `NULL`, wenn es die Zeile nicht gibt. Sie ist verlustfrei: alles, was mit dem Festschreiben gesperrt ist, samt `id` und Kindzeilen in fester Reihenfolge, sodass sich die Zeilen aus dem Dokument aufbauen lassen. Kindzeilen stehen unter dem Namen ihrer Tabelle; sonst lässt sich der Tabelle später keine Spalte hinzufügen (Später gelesene Felder). Jede Spalte nennt sie einzeln (`t.betrag_cent`, nicht `to_jsonb(t)`), ihren Parameter liest sie als `$1`: Unter seinem Namen hätte eine gleichnamige Spalte Vorrang. Die Kindzeilen sperrt die App selbst. Durch `BEGIN ATOMIC` folgt auch sie dem Umbenennen, und Postgres lehnt es ab, eine Spalte, die sie liest, zu löschen oder im Typ zu wechseln; eine Funktion mit dem Rumpf als Text nimmt der Kern deshalb nicht an (unter dem festen Suchpfad läse sie auch eine temporäre Tabelle der schreibenden Sitzung), und legt eine Migration eine Dokumentfunktion später so neu an, meldet es die Prüfung („Dokumentfunktion … ist nicht mit BEGIN ATOMIC angelegt“).
- **Binärdaten:** Ein `bytea` steht nicht im Dokument (als Hex wäre es doppelt so groß wie die Datei, und Postgres komprimiert das nicht), sondern einmal unter seinem SHA-256 in `seal_contents`, nur anhängbar; im Dokument steht an seiner Stelle der SHA-256 (`encode(sha256(t.datei), 'hex')`). Welche Stellen Verweise sind, nennt jedes Format als JSON-Pfade aus Schlüsseln und `[*]` (`seal_formats.content_paths`): beim Standard von selbst, bei einer eigenen Dokumentfunktion als letztes Argument, etwa `SELECT belegt_seal_table('mails', 'locked_at', 'belegt_doc_mail', ARRAY['$.anhaenge[*].datei'])`, und bei jedem weiteren Format wieder (`belegt_seal_format('mails', 'belegt_doc_mail_2', ARRAY['$.anhaenge[*].datei'])`). Ohne Pfade legt der Kern keinen Inhalt ab und vermisst keinen. Lässt ein weiteres Format sie weg, obwohl das davor welche nennt, lehnt der Kern es ab; ohne Verweise steht dort die leere Liste (`ARRAY[]::text[]`). Inhalte aus der Zeile selbst legt der Trigger ab. Inhalte aus Kindzeilen legt die App vor dem Festschreiben ab (`INSERT INTO seal_contents (content) … ON CONFLICT DO NOTHING`); fehlt einer, lehnt der Kern das Festschreiben ab.

### Abgleich

Ein Siegel schützt ein Dokument, die App liest aber aus den Tabellen. Die Prüfung ruft deshalb zu jedem Siegel die Dokumentfunktion seines Formats noch einmal auf und vergleicht das Ergebnis mit dem Dokument. Die Befunde trennen, was geändert wurde:

| `art` | Befund | Was geändert wurde |
| --- | --- | --- |
| `siegel` | Inhalt passt nicht zum Siegel | das Dokument |
| `siegel` | Dokument zum Siegel fehlt, Inhalt zum Dokument fehlt | Dokument oder Inhalt gelöscht |
| `siegel` | Versiegelter Datensatz fehlt, Festschreibung aufgehoben, Festgeschrieben, aber ohne Siegel | die Zeile, an der Sperre vorbei |
| `abgleich` | Tabellen weichen vom Dokument ab | ein Wert einer festgeschriebenen Zeile oder Kindzeile |
| `siegel` | Spalte … geändert, die das Siegel nicht abdeckt; Zeile in … eingefügt, die das Siegel nicht abdeckt | eine Spalte oder Kindtabelle, die erst ein späteres Format liest, an einer Zeile eines älteren |

Ein geändertes Dokument meldet auch der Abgleich, weil die Tabellen nicht mehr dazu passen; `abgleich` allein heißt, dass die Tabellen geändert wurden.

Wie das alte Schema auf das neue abgebildet wird, steht allein in den Dokumentfunktionen; sie sind der Teil, den eine Migration anpasst. Eine ersetzte Dokumentfunktion zeigt die Prüfung der Sperren unten, ein in `seal_formats` ausgetauschter Name oder geänderte `new_fields` der Vergleich mit dem Audit-Log. Eine Funktion ohne das Präfix, eine Formatnummer außer der Reihe und einen Verweis, der kein Pfad aus Schlüsseln und `[*]` ist, nimmt `seal_formats` nicht an, auch nicht mit einem `INSERT` an `<präfix>_seal_format` vorbei; steht doch eine Funktion ohne Präfix dort, meldet es die Prüfung. Mehr hält die Tabelle nicht: Wer in `seal_formats` einfügen darf, legt fest, was neue Siegel abdecken. Das ist ein Recht der Migration; mit getrennten Rollen bekommt die App dort nur `SELECT`.

### Später gelesene Felder

Ein Siegel deckt nur ab, was die Dokumentfunktion seines Formats liest, und der Abgleich ruft genau diese Funktion auf. Bekommt eine Art eine neue Spalte und dafür Format 2, sähe der Abgleich an einer Zeile mit Siegel aus Format 1 nicht, wenn jemand dort die neue Spalte füllt. Deshalb hält `<präfix>_seal_format` in `seal_formats.new_fields` fest, was das neue Format gegenüber dem vorigen neu liest (aus `pg_depend` beider Dokumentfunktionen, die deshalb mit `BEGIN ATOMIC` angelegt sein müssen): je neuer Spalte Tabelle, Feld und den Standardwert beim Anlegen des Formats, je Kindtabelle, die das vorige Format gar nicht las, nur ihren Namen. An Zeilen älterer Formate verlangt die Prüfung, dass eine solche Spalte `NULL` oder beim festgehaltenen Standardwert bleibt (mit `ADD COLUMN … DEFAULT` und einem festen Wert trägt Postgres ihn an allen Zeilen ein; ein später geänderter Standardwert ändert daran nichts. Ein flüchtiger wie `gen_random_uuid()` oder `clock_timestamp()` gibt jeder Zeile einen eigenen Wert, und die Sperre für Migrationen bricht ab) und eine solche Kindtabelle keine Zeile hat.

Gelesen wird über die Dokumentfunktion des späteren Formats, mit ihrer Zuordnung der Kindzeilen; das folgt dem Umbenennen. Darum muss ihr Dokument eine neue Spalte unter ihrem Namen führen, die Spalte einer Kindtabelle in deren Zeilen unter dem Namen der Kindtabelle, und eine neue Kindtabelle ebenso unter ihrem Namen, als Liste oder Objekt. Das prüft `<präfix>_seal_format` an der zuletzt versiegelten Zeile der Art, eine Spalte einer Kindtabelle an der zuletzt versiegelten Zeile mit Kindzeilen, und lehnt das Format sonst ab („Das Dokument von … führt … nicht unter seinem Namen“). Ein Feld, das die Dokumentfunktion als `NULL` weglässt (`jsonb_strip_nulls`), fehlt dort und lässt sich so nicht prüfen; eine neue Spalte steht deshalb auch mit `NULL` im Dokument. Scheitert die Dokumentfunktion des späteren Formats an einer Zeile, ist das deren Befund („Prüfung späterer Felder scheitert: …“), und die Prüfung läuft weiter. Vorbild ist [Haben](https://github.com/Speicherstadt/haben/issues/2780).

### Schema einer versiegelten Tabelle ändern

Eine Migration an einer versiegelten Tabelle steht in einer Transaktion zwischen `SELECT belegt_migration_begin()` und `SELECT belegt_migration_check()`. Meldet die Prüfung danach einen Befund, den es vorher nicht gab, bricht sie ab; ein Befund, den es schon gab, hält sie nicht auf. Ebenso bricht sie ab, wenn ein Befund verschwindet: Sonst könnte eine Migration eine Manipulation verdecken, etwa einen an den Triggern vorbei geänderten Wert zurücksetzen oder eine Funktion der Prüfung neu anlegen. Beseitigt eine Migration einen Befund bewusst, sagt sie das mit `SELECT belegt_migration_check(befunde_beseitigen => true)`; das lässt jeden verschwundenen Befund dieser Migration durch, sie enthält deshalb nur die bewusste Korrektur. Den Kopf der Kette, den ein Trigger sonst erst beim Commit fortschreibt, ziehen beide Funktionen vor ihrer Prüfung nach; so stören Einträge früherer Migrationen derselben Transaktion nicht, wie bei einer neuen Installation, deren Migrationen alle in einer Transaktion laufen.

| Änderung | Was die Migration dazu tut |
| --- | --- |
| Tabelle oder Spalte umbenennen, auch die Spalte zum Festschreiben | nichts |
| Neue Spalte | `SELECT belegt_seal_format('belege')`, bei eigener Funktion `SELECT belegt_seal_format('rechnungen', 'belegt_doc_rechnung_2')`; bis dahin meldet die Prüfung „Spalte … steht nicht im Dokument“, für die versiegelte Tabelle, nicht für Kindtabellen. Ältere Siegel decken die Spalte nicht ab; an ihren Zeilen bleibt sie `NULL` oder bei einem festen Standardwert (Später gelesene Felder). `ADD COLUMN` und das neue Format gehören in dieselbe Migration |
| Neue Kindtabelle | eine neue eigene Dokumentfunktion, die sie unter ihrem Namen aufnimmt, und `SELECT belegt_seal_format('rechnungen', 'belegt_doc_rechnung_2', …)`; an Zeilen älterer Formate bleibt sie leer |
| Typ wechseln, Spalte in eine andere Tabelle verlegen | Postgres lehnt das ab, solange eine Dokumentfunktion die Spalte liest. Die Migration löscht die Funktion, ändert das Schema und legt die Funktion unter demselben Namen neu an, sodass sie für die alten Zeilen dasselbe Dokument liefert; ein neues Format deckt für neue Siegel den neuen Typ ab |

```sql
SELECT belegt_migration_begin();
DROP FUNCTION belegt_doc_spesen_1(uuid);
ALTER TABLE spesen ALTER COLUMN tag TYPE timestamp;
CREATE FUNCTION belegt_doc_spesen_1(rid uuid) RETURNS jsonb LANGUAGE sql STABLE
BEGIN ATOMIC
  SELECT jsonb_build_object('id', t.id, 'tag', t.tag::date, 'locked_at', t.locked_at) FROM spesen t WHERE t.id = $1;
END;
SELECT belegt_seal_format('spesen'); -- neue Siegel mit dem Zeitpunkt statt des Tags
SELECT belegt_migration_check();
```

### Von Vorlage 0.4 auf 0.5

Ein Projekt, das die Vorlage 0.4 schon in seinen Migrationen hat, bekommt 0.5 nicht durch das Update des Pakets, und das Paket liefert dafür keinen Weg mit. Die Migration legt `seal_formats.new_fields` an (`jsonb NOT NULL DEFAULT '[]'`), löscht `<präfix>_migration_check()` und legt die Funktionen der Vorlage neu an. Formate von vor 0.5 halten keine später gelesenen Felder fest.

### Bestand überführen (Format 0)

Ein Projekt mit der Vorlage bis 0.3 (Siegel über die Zeile, Tabellen- und Spaltennamen im Hash) stellt mit einer neuen Migration um:

```ts
import { umstellungSql } from "@speicherstadt/gobd-kern/sql";

const sql = umstellungSql({ praefix: "belegt" }); // schema: wo die Vorlage ihre Tabellen angelegt hat, ohne Angabe public
```

Kein Siegel wird neu ausgestellt. Zu jedem alten Siegel liegt danach der Text, über den sein Hash ging, als Format 0 in `seal_documents`; Binärdaten stehen auch dort als Verweis, zum Nachrechnen setzt die Prüfung sie wieder ein; die Umstellung legt dafür jede versiegelte Binärdatei ein zweites Mal ab, in `seal_contents`. Der Abgleich vergleicht die Tabellen mit diesem Text, über eine Dokumentfunktion je Art, die wie oben dem Umbenennen folgt. War ein Siegel schon gebrochen, ist sein Text der Stand bei der Umstellung, er gilt nie als Wahrheit, und der Befund bleibt derselbe. Neue Siegel bekommen Format 1.

Die Umstellung läuft unter der Sperre für Migrationen, bricht also ab, wenn ein Befund dazukommt oder verschwindet, und steht mit einem Hinweis im Audit-Log. Sie öffnet selbst keine Transaktion und braucht eine um alle ihre Anweisungen, wie Drizzle sie um seine Migrationen legt; einzeln ausgeführt bricht sie ab, bevor sie etwas ändert. Sie bricht ab, wenn die Anmeldung einer Tabelle in `sealed_tables` nicht zum Audit-Log passt; das ist vorher zu klären. Ebenso bei einer versiegelten Spalte vom Typ `regclass`, `regproc` oder `regtype`: Unter dem festen Suchpfad kommt ihr Wert mit Schema heraus und passt nicht mehr zum alten Siegel. Bei einer Spalte vom Typ `money`, versiegelt unter einem `lc_monetary`, das Geld anders schreibt als C: Läuft die Umstellung im selben `lc_monetary`, bricht sie ab; sonst geht sie durch, und diese Siegel bleiben mit „Inhalt passt nicht zum Siegel“ gemeldet, wie schon von der Prüfung bis 0.3 in dieser Sitzung. Danach entfernt sie `sealed_tables`; die Anmeldungen stehen im Audit-Log. Ein Projekt, das die Tabelle in seinem Schema oder in den Rechten seiner Rollen nennt, streicht sie dort in derselben Änderung. `seals.columns` bleibt für die alten Siegel. Mit getrennten Rollen entzieht die Migration der App danach, was sie bis 0.3 zum Schreiben brauchte: `INSERT` auf `audit_log` und `seals`, `UPDATE` auf `audit_chain` und `USAGE` auf `audit_log_id_seq` und `seals_id_seq`. Sonst schreibt sie weiter Einträge, die als gültige Glieder der Kette gelten. Danach braucht sie nur die Rechte unter „SQL-Vorlage“. Die Umstellung legt alle Funktionen der Vorlage neu an, mit festem Suchpfad und den Rechten des Eigentümers wie oben. Was ein Projekt sonst mit `ALTER FUNCTION` daran gesetzt hat, ist danach weg (Eigentümer und Rechte bleiben, `EXECUTE` an den drei Trigger-Funktionen hat `PUBLIC` danach nicht mehr), und `<präfix>_seal_table` gibt es nur noch mit vier Parametern, ein `REVOKE` an der alten Fassung gilt für die neue nicht. Beides setzt die Migration nach der Umstellung erneut.

Haben verwendet die Vorlage nicht, sondern eigene Migrationen, und übernimmt das dort ([haben#2780](https://github.com/Speicherstadt/haben/issues/2780)).

### Was ausgeschlossen bleibt

- Festgeschriebene Daten fachlich ändern, etwa alte Belege in ein neues Modell umrechnen: Das verbieten die GoBD (Rz. 58 ff. und 107 ff.), unabhängig vom Siegel. Eine Migration darf nur das Format der Daten umsetzen, nicht ihren Inhalt (Rz. 142 Nr. 1).
- Eine Spalte entfernen, deren Werte in Dokumenten stehen: Der Abgleich braucht sie weiter. Ob das Dokument später allein gilt und die Tabellen daraus abgeleitet werden, klärt [#48](https://github.com/Speicherstadt/bausteine/issues/48).
- Ein Siegel neu ausstellen oder ein Dokument ändern: Beide Tabellen lassen sich nur ergänzen.

## Sperren prüfen

`<präfix>_integrity_problems` prüft Kette, Siegel und Abgleich, aber nicht, ob die Trigger noch wirken: Ein Eigentümer oder Superuser kann einen Trigger abschalten oder löschen, eine Funktion ersetzen oder mit `session_replication_role = replica` alle normalen Trigger aussetzen. Das Modul liest dazu den Katalog und vergleicht ihn mit einem Sollbestand, den die App aus einer frisch migrierten Datenbank erzeugt und mit jeder Version ausliefert.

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

Zum Sollbestand gehören alle Trigger im Schema, ihre Funktionen und alle Funktionen `<präfix>_…` mit Hash über Rumpf und Definition, die Standardwerte der übergebenen Tabellen, die eingebauten Funktionen von PostgreSQL, die nicht fest eingebaut sind, und die Mitglieder der Erweiterungen. `tabellen` nennt die Tabellen, deren Standardwerte zählen, etwa die versiegelten (`<präfix>_sealed_relations()`, dort als `regclass` und damit im Suchpfad ohne Schema), mit Schema wie `public.eingaenge`: Zu einem Namen ohne Schema liest das Modul keine Standardwerte und meldet keinen Fehler; im Generator darf es eine Funktion sein, die sie in derselben Transaktion abfragt. `pruefsumme(bestand)` bildet einen SHA-256 über einen Bestand ohne die eingebauten Funktionen, unabhängig von Reihenfolge und Formatierung; eine App kann so die Prüfsumme ihres ausgelieferten Sollbestands veröffentlichen und die des eigenen Bestands daneben zeigen. Befunde und Hinweise kommen als Daten (`art` und das betroffene Objekt), die Texte macht die App. Ein zusätzlicher Trigger ist nur ein Hinweis, auf `audit_log` und `audit_chain` aber ein Befund (`trigger-am-audit-log`), ebenso auf `seals`, `seal_formats`, `seal_documents` und `seal_contents` (`trigger-an-siegeln`): Auf `audit_log` kann er Einträge vor dem Hashen ändern oder verwerfen, `audit_chain` hält den Kopf der Kette, auf den Siegeln ändert oder verwirft er beim Festschreiben ein Siegel, sein Dokument, einen Inhalt oder ein Format; ein Trigger aus dem Sollbestand, der fehlt, aus oder verändert ist, ist immer ein Befund. Darf außer dem Eigentümer eine Rolle eine Trigger-Funktion `<präfix>_…` mit `SECURITY DEFINER` ausführen, ist auch das ein Befund (`funktion-ausfuehrbar`, `PUBLIC` für jede Rolle): Sie hängte sie an eine eigene Tabelle und schriebe mit den Rechten des Eigentümers. Zeilensicherheit, Policies und Regeln (`CREATE RULE`, außer der Abfrage `_RETURN` einer Sicht) im Schema sind immer Befunde, sie stehen nicht im Sollbestand: Eine Regel `ON INSERT TO audit_log DO INSTEAD NOTHING` verwirft jeden Eintrag ins Audit-Log, ohne dass die Kette bricht.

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
| `KERN_TEXTE`, `kernAbschnitt`, `datenbankRollenText` | Texte zu Sperren, Audit-Log, Hash-Kette, Siegel, Prüfung, Prüfwert und Dateispeicher, mit `dateien: true`, dazu `objektspeicher: true` für den Bucket statt des Dateisystems und `verschluesselt: true`, wenn die Funktionen der App wie unter [Verschlüsselung](#verschlüsselung) verschlüsseln und den Hash im Namen verbergen, mit `dokumente: true` (für eine App mit Siegeln über Dokumente) auch zu Dokument und Abgleich, mit Randziffern der GoBD, nur was dieses Paket zusagt; dazu die wirksamen Rechte der Datenbankanmeldung |
| `alsMarkdown`, `markdownText`, `standText` | Ausgabe als CommonMark, Text aus Angaben maskiert |

Geheimnisse gehören nicht in das Dokument; die App gibt nur Namen, Rollen und Zeitpunkte hinein.

## Installieren

Nicht auf npm, sondern als Datei am Release `gobd-kern-vX.Y.Z` von [bausteine](https://github.com/Speicherstadt/bausteine/releases), das nach jedem Merge von selbst entsteht:

```sh
bun add https://github.com/Speicherstadt/bausteine/releases/download/gobd-kern-vX.Y.Z/gobd-kern.tgz
```

Das Paket enthält TypeScript-Quellen, für Bun und Bundler wie Vite. Ab 0.2.0 braucht es `zod` (Version 4) für das Schema der Angaben.
