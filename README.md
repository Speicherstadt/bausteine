# @firsttris/erechnung

E-Rechnung nach EN 16931, aus [Haben](https://github.com/Speicherstadt/haben) herausgelöst, damit auch andere Apps XRechnung und ZUGFeRD aus ihren eigenen Daten erzeugen. Das Paket kennt keine App und rechnet nichts: Es schreibt ein fertiges Rechnungsmodell als XML und bettet es in ein PDF ein.

| Modul | Aufgabe |
| --- | --- |
| `@firsttris/erechnung/modell` | Rechnungsmodell (`Invoice` und seine Teile) mit den Namen der UBL-Elemente (EN 16931-3-2), Attribute als „Element@Attribut“, Beträge als fertig formatierte Zahlen (`"1234.56"`) |
| `@firsttris/erechnung/cii` | `ciiXml(invoice, profil)`: CII (UN/CEFACT D16B) für XRechnung (`"xrechnung"`) oder Factur-X EN 16931 (`"factur-x"`) |
| `@firsttris/erechnung/ubl` | `ublXml(invoice)`: UBL 2.1 für XRechnung, Rechnung oder Gutschrift (`InvoiceTypeCode` 381 → `CreditNote`) |
| `@firsttris/erechnung/zugferd` | `embedFacturX(pdf, xml, datum)` bettet das CII als `factur-x.xml` in ein PDF/A-3b ein (ZUGFeRD 2.3 / Factur-X 1.07), `extractFacturXXml(pdf)` liest es wieder aus |
| `@firsttris/erechnung/codelisten` | Ländercodes (`LAENDERCODES`), Währungen (`WAEHRUNGSCODES`) und Einheiten nach UN/ECE Rec. 20/21 (`EINHEITENCODES`), wie EN 16931 sie zulässt |
| `@firsttris/erechnung/xml-baum` | Der kleine XML-Baum, mit dem CII und UBL geschrieben werden (`el`, `txt`, `elIf`, `xmlDocument`) |

Alles gibt es auch über `@firsttris/erechnung`.

```ts
import { ciiXml, embedFacturX, type Invoice, ublXml } from "@firsttris/erechnung";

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

Summen, Steuern und Rundung rechnet die App selbst; das Paket schreibt, was im Modell steht, und prüft nur die Reihenfolge der UBL-Elemente (ein Feld ohne Platz im Schema ist ein Fehler). Das Modell enthält die Felder, die Haben füllt, nicht alle der EN 16931. Ob eine Rechnung gültig ist, sagt erst der [KoSIT-Validator](https://github.com/itplr-kosit/validator) für XRechnung bzw. der [Mustang-Validator](https://www.mustangproject.org/) für ZUGFeRD; Haben prüft damit seine Beispielrechnungen bei jeder Änderung an diesem Paket in der CI.

`embedFacturX` erwartet ein PDF/A-3b, dessen XMP schon eine Liste von Erweiterungsschemas hat (`<pdfaExtension:schemas><rdf:Bag>`), wie die PDFs aus [Typst](https://typst.app/) mit `pdf-standard: "a-3b"`; es ergänzt Anhang, `/AF` und die Factur-X-Angaben im XMP. Dieselben Eingaben ergeben dasselbe PDF.

## Installieren

Nicht auf npm, sondern als Datei an den Releases `erechnung-vX.Y.Z` von Haben (Actions › *E-Rechnung als Release*):

```sh
bun add https://github.com/Speicherstadt/haben/releases/download/erechnung-v0.1.0/firsttris-erechnung-0.1.0.tgz
```

Das Paket enthält TypeScript-Quellen, für Bun und Bundler wie Vite. Es braucht `pdf-lib` und `node:zlib` (Bun oder Node).
