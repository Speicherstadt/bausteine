# @speicherstadt/erechnung

E-Rechnung nach EN 16931, aus [Haben](https://github.com/Speicherstadt/haben) herausgelöst, damit auch andere Apps XRechnung und ZUGFeRD aus ihren eigenen Daten erzeugen und eingehende E-Rechnungen lesen. Das Paket kennt keine App und rechnet nichts: Es schreibt ein fertiges Rechnungsmodell als XML, bettet es in ein PDF ein und liest XML oder PDF zurück in Beträge und Angaben.

| Modul | Aufgabe |
| --- | --- |
| `@speicherstadt/erechnung/modell` | Rechnungsmodell (`Invoice` und seine Teile) mit den Namen der UBL-Elemente (EN 16931-3-2), Attribute als „Element@Attribut“, Beträge als fertig formatierte Zahlen (`"1234.56"`) |
| `@speicherstadt/erechnung/cii` | `ciiXml(invoice, profil)`: CII (UN/CEFACT D16B) für XRechnung (`"xrechnung"`) oder Factur-X EN 16931 (`"factur-x"`) |
| `@speicherstadt/erechnung/ubl` | `ublXml(invoice)`: UBL 2.1 für XRechnung, Rechnung oder Gutschrift (`InvoiceTypeCode` 381 → `CreditNote`) |
| `@speicherstadt/erechnung/zugferd` | `embedFacturX(pdf, xml, datum)` bettet das CII als `factur-x.xml` in ein PDF/A-3b ein (ZUGFeRD 2.3 / Factur-X 1.07), `extractFacturXXml(pdf)` liest es wieder aus |
| `@speicherstadt/erechnung/codelisten` | Ländercodes (`LAENDERCODES`), Währungen (`WAEHRUNGSCODES`) und Einheiten nach UN/ECE Rec. 20/21 (`EINHEITENCODES`), wie EN 16931 sie zulässt |
| `@speicherstadt/erechnung/lesen` | `parseEInvoiceXml(xml)` liest eingehende E-Rechnungen aus XML: XRechnung als CII oder UBL, das CII von ZUGFeRD 1/2 und Factur-X; `tryParseEInvoiceXml(xml)` gibt den Fehler als Wert zurück. Ohne Node-Module, läuft auch im Browser |
| `@speicherstadt/erechnung/lesen-pdf` | `readEInvoice(datei)` liest eine hochgeladene Datei, XML oder PDF; `extractEmbeddedXml(pdf)` holt die Rechnungs-XML aus einem PDF, mit Grenzen gegen Deflate-Bomben. Braucht Bun oder Node |
| `@speicherstadt/erechnung/xml-baum` | Der kleine XML-Baum, mit dem CII und UBL geschrieben werden (`el`, `txt`, `elIf`, `xmlDocument`) |

Alles gibt es auch über `@speicherstadt/erechnung`; das zieht mit `zugferd` und `lesen-pdf` aber `node:zlib` nach. Im Browser `@speicherstadt/erechnung/lesen` direkt importieren.

```ts
import { ciiXml, embedFacturX, type Invoice, ublXml } from "@speicherstadt/erechnung";

const ust19 = { "cbc:ID": "S", "cbc:Percent": "19", "cac:TaxScheme": { "cbc:ID": "VAT" } };
const anschrift = { "cbc:StreetName": "Speicherstadt 1", "cbc:CityName": "Hamburg", "cbc:PostalZone": "20457", "cac:Country": { "cbc:IdentificationCode": "DE" } };

const invoice: Invoice = {
  "cbc:ID": "RE-2026-0001",
  "cbc:IssueDate": "2026-11-30",
  "cbc:DueDate": "2026-12-14",
  "cbc:InvoiceTypeCode": "380",
  "cbc:DocumentCurrencyCode": "EUR",
  "cbc:BuyerReference": "04011000-12345-34", // Leitweg-ID oder Bestellzeichen
  "cac:AccountingSupplierParty": {
    "cac:Party": {
      "cbc:EndpointID": "rechnung@example.org",
      "cbc:EndpointID@schemeID": "EM",
      "cac:PostalAddress": anschrift,
      "cac:PartyTaxScheme": { "cbc:CompanyID": "DE123456789", "cac:TaxScheme": { "cbc:ID": "VAT" } },
      "cac:PartyLegalEntity": { "cbc:RegistrationName": "Muster GmbH" },
    },
  },
  "cac:AccountingCustomerParty": {
    "cac:Party": { "cbc:EndpointID": "einkauf@example.org", "cbc:EndpointID@schemeID": "EM", "cac:PostalAddress": anschrift, "cac:PartyLegalEntity": { "cbc:RegistrationName": "Kunde AG" } },
  },
  "cac:PaymentMeans": [{ "cbc:PaymentMeansCode": "58", "cac:PayeeFinancialAccount": { "cbc:ID": "DE02120300000000202051", "cbc:Name": "Muster GmbH" } }],
  "cac:TaxTotal": [
    {
      "cbc:TaxAmount": "19.00",
      "cbc:TaxAmount@currencyID": "EUR",
      "cac:TaxSubtotal": [{ "cbc:TaxableAmount": "100.00", "cbc:TaxableAmount@currencyID": "EUR", "cbc:TaxAmount": "19.00", "cbc:TaxAmount@currencyID": "EUR", "cac:TaxCategory": ust19 }],
    },
  ],
  "cac:LegalMonetaryTotal": {
    "cbc:LineExtensionAmount": "100.00",
    "cbc:LineExtensionAmount@currencyID": "EUR",
    "cbc:TaxExclusiveAmount": "100.00",
    "cbc:TaxExclusiveAmount@currencyID": "EUR",
    "cbc:TaxInclusiveAmount": "119.00",
    "cbc:TaxInclusiveAmount@currencyID": "EUR",
    "cbc:PayableAmount": "119.00",
    "cbc:PayableAmount@currencyID": "EUR",
  },
  "cac:InvoiceLine": [
    {
      "cbc:ID": "1",
      "cbc:InvoicedQuantity": "2",
      "cbc:InvoicedQuantity@unitCode": "HUR",
      "cbc:LineExtensionAmount": "100.00",
      "cbc:LineExtensionAmount@currencyID": "EUR",
      "cac:Item": { "cbc:Name": "Beratung", "cac:ClassifiedTaxCategory": ust19 },
      "cac:Price": { "cbc:PriceAmount": "50.00", "cbc:PriceAmount@currencyID": "EUR" },
    },
  ],
};

const xrechnungCii = ciiXml(invoice, "xrechnung");
const xrechnungUbl = ublXml(invoice);
const zugferd = await embedFacturX(pdfA3, ciiXml(invoice, "factur-x"), invoice["cbc:IssueDate"]);
```

Summen, Steuern und Rundung rechnet die App selbst; das Paket schreibt, was im Modell steht, und prüft nur die Reihenfolge der UBL-Elemente (ein Feld ohne Platz im Schema ist ein Fehler). Das Modell enthält die Felder, die Haben füllt, nicht alle der EN 16931. Rechnungsbegründende Unterlagen (BG-24) stehen als `cac:AdditionalDocumentReference` darin, die Datei als Base64-Text, den die App liefert; im CII schreibt das Paket sie als `ram:AdditionalReferencedDocument` mit TypeCode 916. Größe des XML und eindeutige Dateinamen (XRechnung BR-DE-22) prüft das Paket nicht. Ob eine Rechnung gültig ist, sagt erst der [KoSIT-Validator](https://github.com/itplr-kosit/validator) für XRechnung bzw. der [Mustang-Validator](https://www.mustangproject.org/) für ZUGFeRD; Haben prüft damit seine Beispielrechnungen bei jeder Änderung an diesem Paket in der CI.

`embedFacturX` erwartet ein PDF/A-3b, dessen XMP schon eine Liste von Erweiterungsschemas hat (`<pdfaExtension:schemas><rdf:Bag>`), wie die PDFs aus [Typst](https://typst.app/) mit `pdf-standard: "a-3b"`; es ergänzt Anhang, `/AF` und die Factur-X-Angaben im XMP. Dieselben Eingaben ergeben dasselbe PDF.

## Lesen

`readEInvoice` nimmt eine hochgeladene Datei. Ein PDF ohne Rechnungs-XML, ein Bild oder eine andere Datei ergibt `null`; ein XML, das keine E-Rechnung ist oder dem eine Pflichtangabe fehlt, wirft `EInvoiceParseError` mit einer deutschen Meldung.

```ts
import { tryParseEInvoiceXml } from "@speicherstadt/erechnung/lesen";
import { readEInvoice } from "@speicherstadt/erechnung/lesen-pdf";

const gelesen = await readEInvoice({ bytes, mimeType: "application/pdf", filename: "rechnung.pdf" });
if (gelesen) {
  const { invoice, source } = gelesen; // source: "zugferd" (aus dem PDF) oder "xrechnung" (XML)
  console.log(invoice.seller.name, invoice.number, invoice.issueDate, invoice.gross); // gross 119000 = 1.190,00 €
  for (const steuer of invoice.taxes) console.log(steuer.rate, steuer.base, steuer.tax); // rate 1900 = 19 %
}

// XML, auch im Browser; Fehler als Wert statt als Ausnahme
const ergebnis = tryParseEInvoiceXml(xml);
if (!ergebnis.ok) console.warn(ergebnis.error); // etwa „Rechnungsnummer fehlt in der E-Rechnung“
```

Beträge sind ganze Cent (`Cents`), Steuersätze Basispunkte (`BasisPoints`), Mengen Tausendstel (`Millis`). Summen mit mehr als zwei Nachkommastellen sind ein Fehler, Positionen werden kaufmännisch gerundet, Gutschriften (etwa Rechnungsart 381) stehen negativ im Ergebnis. Gelesen wird, was eine Buchhaltung für den Beleg braucht (Verkäufer, Käufer mit Name und USt-IdNr., Nummer, Daten, Beträge je Steuersatz, Positionen, Zahlungsbedingungen, vorausgegangene Rechnungen), nicht jedes Feld der EN 16931. Aus einem PDF entpackt `lesen-pdf` höchstens acht Anlagen bis je 32 MB.

## Installieren

Nicht auf npm, sondern als Datei am Release `erechnung-vX.Y.Z` von [bausteine](https://github.com/Speicherstadt/bausteine/releases), das nach jedem Merge von selbst entsteht:

```sh
bun add https://github.com/Speicherstadt/bausteine/releases/download/erechnung-vX.Y.Z/erechnung.tgz
```

Das Paket enthält TypeScript-Quellen, für Bun und Bundler wie Vite. Es braucht `pdf-lib` und `fast-xml-parser`, `zugferd` und `lesen-pdf` dazu `node:zlib` (Bun oder Node).
