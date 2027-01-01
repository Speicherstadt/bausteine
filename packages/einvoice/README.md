# @speicherstadt/einvoice

EN 16931 e-invoicing extracted from [Haben](https://github.com/Speicherstadt/haben) so other apps can generate XRechnung and ZUGFeRD from their own data and read incoming e-invoices. Framework- and app-agnostic, without arithmetic: it serializes a prepared invoice model to XML, embeds it into a PDF, and parses XML or PDF back into amounts and fields.

| Module | Purpose |
| --- | --- |
| `@speicherstadt/einvoice/model` | Invoice model (`Invoice` and its parts) using UBL element names (EN 16931-3-2), attributes as `Element@Attribute`, amounts as pre-formatted decimal strings (`"1234.56"`) |
| `@speicherstadt/einvoice/cii` | `ciiXml(invoice, profile)`: CII (UN/CEFACT D16B) for XRechnung (`"xrechnung"`) or Factur-X EN 16931 (`"factur-x"`) |
| `@speicherstadt/einvoice/ubl` | `ublXml(invoice)`: UBL 2.1 for XRechnung, invoice or credit note (`InvoiceTypeCode` 381 → `CreditNote`) |
| `@speicherstadt/einvoice/zugferd` | `embedFacturX(pdf, xml, date)` embeds CII as `factur-x.xml` in a PDF/A-3b (ZUGFeRD 2.3 / Factur-X 1.07); `extractFacturXXml(pdf)` reads it back |
| `@speicherstadt/einvoice/code-lists` | Country codes (`COUNTRY_CODES`), currencies (`CURRENCY_CODES`), UN/ECE Rec. 20/21 unit codes (`UNIT_CODES`), and UNTDID 1153 schemes for the invoiced object (`OBJECT_SCHEME_CODES`) allowed by EN 16931 |
| `@speicherstadt/einvoice/read` | `parseEInvoiceXml(xml)` parses incoming e-invoices from XML (XRechnung CII/UBL, ZUGFeRD 1/2, Factur-X); `tryParseEInvoiceXml(xml)` returns errors as values. Zero Node built-ins, runs in browsers |
| `@speicherstadt/einvoice/read-document` | `readEInvoiceDocument(xml)` returns a whole invoice for showing it: every element, with BT/BG numbers, and the attachments. Zero Node built-ins |
| `@speicherstadt/einvoice/read-pdf` | `readEInvoice(file)` reads an uploaded XML or PDF file, `readEInvoiceXml(file)` only its XML; `extractEmbeddedXml(pdf)` extracts invoice XML from a PDF with deflate-bomb limits (`DecompressionStream`, runs in browsers, Bun, and Node) |
| `@speicherstadt/einvoice/xml-tree` | Minimal XML tree used by CII and UBL serialization (`el`, `txt`, `elIf`, `xmlDocument`) |

Everything is also re-exported from `@speicherstadt/einvoice` with zero Node built-ins; if you only parse XML in the browser and want to avoid pulling in `pdf-lib`, import `@speicherstadt/einvoice/read` directly.

For a payment due to a party other than the seller, set `"cac:PayeeParty": { "cac:PartyName": { "cbc:Name": "Factor Ltd" } }`.
Both UBL and CII include the separate payee (BG-10) and require a non-blank name (BT-59) that differs from the seller's registration name (BR-17). Set the recipient's account under `cac:PaymentMeans[].cac:PayeeFinancialAccount` and add any assignment notice to the invoice-level `cbc:Note` list.

```ts
import { ciiXml, embedFacturX, type Invoice, ublXml } from "@speicherstadt/einvoice";

const vat19 = { "cbc:ID": "S", "cbc:Percent": "19", "cac:TaxScheme": { "cbc:ID": "VAT" } };
const address = { "cbc:StreetName": "Speicherstadt 1", "cbc:CityName": "Hamburg", "cbc:PostalZone": "20457", "cac:Country": { "cbc:IdentificationCode": "DE" } };

const invoice: Invoice = {
  "cbc:ID": "RE-2026-0001",
  "cbc:IssueDate": "2026-11-30",
  "cbc:DueDate": "2026-12-14",
  "cbc:InvoiceTypeCode": "380",
  "cbc:DocumentCurrencyCode": "EUR",
  "cbc:BuyerReference": "04011000-12345-34", // Leitweg-ID or buyer reference
  "cac:AccountingSupplierParty": {
    "cac:Party": {
      "cbc:EndpointID": "billing@example.org",
      "cbc:EndpointID@schemeID": "EM",
      "cac:PostalAddress": address,
      "cac:PartyTaxScheme": { "cbc:CompanyID": "DE123456789", "cac:TaxScheme": { "cbc:ID": "VAT" } },
      "cac:PartyLegalEntity": { "cbc:RegistrationName": "Muster GmbH" },
    },
  },
  "cac:AccountingCustomerParty": {
    "cac:Party": { "cbc:EndpointID": "purchasing@example.org", "cbc:EndpointID@schemeID": "EM", "cac:PostalAddress": address, "cac:PartyLegalEntity": { "cbc:RegistrationName": "Kunde AG" } },
  },
  "cac:PaymentMeans": [{ "cbc:PaymentMeansCode": "58", "cac:PayeeFinancialAccount": { "cbc:ID": "DE02120300000000202051", "cbc:Name": "Muster GmbH" } }],
  "cac:TaxTotal": [
    {
      "cbc:TaxAmount": "19.00",
      "cbc:TaxAmount@currencyID": "EUR",
      "cac:TaxSubtotal": [{ "cbc:TaxableAmount": "100.00", "cbc:TaxableAmount@currencyID": "EUR", "cbc:TaxAmount": "19.00", "cbc:TaxAmount@currencyID": "EUR", "cac:TaxCategory": vat19 }],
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
      "cac:Item": { "cbc:Name": "Consulting", "cac:ClassifiedTaxCategory": vat19 },
      "cac:Price": { "cbc:PriceAmount": "50.00", "cbc:PriceAmount@currencyID": "EUR" },
    },
  ],
};

const xrechnungCii = ciiXml(invoice, "xrechnung");
const xrechnungUbl = ublXml(invoice);
const zugferd = await embedFacturX(pdfA3, ciiXml(invoice, "factur-x"), invoice["cbc:IssueDate"]);
```

Totals, taxes, and rounding are computed by the app; this package serializes what the model holds and checks UBL element ordering (a key without a schema slot throws an error) and requires a separate payee to have a name other than the seller's. The model covers the fields Haben populates, not every EN 16931 field.

**Preceding invoices (BG-3).** UBL writes every `cac:BillingReference`. CII D16B allows only one `ram:InvoiceReferencedDocument`, so both CII profiles write the first reference. Put the invoice being corrected first. For a final invoice, identify all deducted advances in the line descriptions as well.

Additional supporting documents (BG-24) are passed as `cac:AdditionalDocumentReference` with Base64 content; in CII they are written as `ram:AdditionalReferencedDocument` with TypeCode 916. XML size and unique filenames (XRechnung BR-DE-22) are not checked here. Schema and business-rule compliance is verified by the [KoSIT validator](https://github.com/itplr-kosit/validator) for XRechnung and [Mustang](https://www.mustangproject.org/) for ZUGFeRD; Haben runs both on its sample invoices in CI.

Model keys of the references BT-11 to BT-19 and BT-132:

| Term | Model key |
| --- | --- |
| BT-11 project | `cac:ProjectReference`; a UBL credit note gets `cac:AdditionalDocumentReference` with type 50, CII the fixed name `Project reference` |
| BT-12 contract | `cac:ContractDocumentReference` |
| BT-13, BT-14 purchase and sales order | `cac:OrderReference` (`cbc:ID` is `NA` without a purchase order) |
| BT-15 receiving advice | `cac:ReceiptDocumentReference` |
| BT-16 despatch advice | `cac:DespatchDocumentReference` |
| BT-17 tender or lot | `cac:OriginatorDocumentReference` |
| BT-18 invoiced object | `cac:AdditionalDocumentReference` with `"cbc:DocumentTypeCode": "130"` and optionally the scheme (BT-18-1, one of `OBJECT_SCHEME_CODES`) in `cbc:ID@schemeID` |
| BT-19 buyer accounting reference | `cbc:AccountingCost` |
| BT-132 purchase order line | `cac:OrderLineReference` with `cbc:LineID` on the `cac:InvoiceLine`; trimmed, omitted if blank |

`embedFacturX` expects a PDF/A-3b whose XMP already contains an extension schemas bag (`<pdfaExtension:schemas><rdf:Bag>`), such as PDFs produced by [Typst](https://typst.app/) with `pdf-standard: "a-3b"`; it adds the attachment, `/AF`, and Factur-X XMP metadata. Identical inputs produce identical PDFs.

## Reading

`readEInvoice` takes an uploaded file. A PDF without invoice XML, an image, or any other file returns `null`; XML that is not an e-invoice, contains a `<!DOCTYPE>` declaration (in the prolog as XML 1.0 reads it, or wherever the parser reads one), or misses a required field throws `EInvoiceParseError`. Only the five entities XML predefines and character references are decoded; names like `&nbsp;` stay as written.

```ts
import { tryParseEInvoiceXml } from "@speicherstadt/einvoice/read";
import { readEInvoice } from "@speicherstadt/einvoice/read-pdf";

const read = await readEInvoice({ bytes, mimeType: "application/pdf", filename: "invoice.pdf" });
if (read) {
  const { invoice, source } = read; // source: "zugferd" (from PDF) or "xrechnung" (XML)
  console.log(invoice.seller.name, invoice.number, invoice.issueDate, invoice.gross); // gross 119000 = 1,190.00 EUR
  for (const tax of invoice.taxes) console.log(tax.rate, tax.base, tax.tax); // rate 1900 = 19%
}

// XML only, also runs in browsers; returns errors as values instead of throwing
const result = tryParseEInvoiceXml(xml);
if (!result.ok) console.warn(result.error); // e.g. "Missing invoice number in e-invoice"
```

Amounts are integer cents (`Cents`), tax rates are basis points (`BasisPoints`), and quantities are thousandths (`Millis`). Totals with more than two decimal places throw an error, line totals are rounded half-up, and credit notes (e.g. type code 381) are returned with negative amounts. The reader extracts what accounting needs for a voucher (seller, buyer name and VAT ID, number, dates, the references BT-11 to BT-19, totals per tax rate, the rounding amount (BT-114, `rounding`, 0 if absent; part of the amount due, not of the gross total), lines, payment terms, preceding invoices), not every EN 16931 field. From a PDF, `read-pdf` inflates at most 8 distinct attachments up to 32 MB each.

`readEInvoice`, `readEInvoiceXml` and `extractEmbeddedXml` read XML as UTF-8, as UTF-16 behind its byte order mark, or as ISO-8859-1 or US-ASCII (both read as windows-1252), windows-1252 or ISO-8859-15 when the XML declaration names it. They throw `EInvoiceParseError`, also for the XML attachment of a PDF, for:

- any other encoding, such as UTF-7, Shift_JIS or Big5;
- bytes that are not valid in the encoding;
- UCS-4, EBCDIC, UTF-16 without byte order mark, or a second byte order mark;
- a declaration that contradicts the byte order mark (behind a UTF-16 mark only `UTF-16` or the name of its byte order fits) or does not end within the first KB.

A PDF attachment that no XML parser would read as a document, such as a spreadsheet, is skipped; such a file returns `null` unless its MIME type or name says XML.

## Showing an invoice completely

`parseEInvoiceXml` returns what accounting needs. To show a received invoice with everything in it, `readEInvoiceDocument` returns every element and attribute as the XML holds it, in document order, with the business terms and groups of EN 16931-1:

```ts
import { readEInvoiceDocument } from "@speicherstadt/einvoice/read-document";
import { readEInvoiceXml } from "@speicherstadt/einvoice/read-pdf";

const read = await readEInvoiceXml({ bytes, mimeType: "application/pdf", filename: "invoice.pdf" });
if (read) {
  const { syntax, root, attachments } = readEInvoiceDocument(read.xml);
  // A PDF carries CII: root is <CrossIndustryInvoice>; under it <ExchangedDocument> holds { name: "ID", term: "BT-1", value: "RE-1" }
}
```

- Nothing is converted: amounts and dates stay text, credit notes keep their signs, and a missing required field is no error. Only unreadable XML, a `<!DOCTYPE>` and documents that are neither CII nor UBL throw `EInvoiceParseError`.
- Element text comes without surrounding white space. Names come without namespace prefix, so of two attributes that differ only in their prefix one is kept; namespace declarations and comments are dropped.
- `term` is set where EN 16931-3-2 (UBL) and EN 16931-3-3 (CII) put a term or group, largely following the XSL of [xrechnung-visualization](https://github.com/itplr-kosit/xrechnung-visualization) and the [CEN rules](https://github.com/ConnectingEurope/eInvoicing-EN16931), with deviations commented in the source; sub lines of the XRechnung extension carry its `BG-DEX` groups; `attributeTerms` holds those of attributes (BT-82, BT-130, BT-150). Everything else is kept without a term, also all of ZUGFeRD 1.0, which predates the norm.
- `attachments` are the supporting documents (BG-24) with their decoded content or external address. ID, MIME type, filename and address are the sender's claim: check them before storing or serving a file, and the scheme of an address before linking to it. Addresses are not fetched.

`readEInvoiceXml` returns the XML of a file or PDF without parsing it, so it also reads invoices that `readEInvoice` rejects.

## Installing

Not on npm — installed from the `einvoice-vX.Y.Z` release tarball of [bausteine](https://github.com/Speicherstadt/bausteine/releases), published automatically on every merge:

```sh
bun add https://github.com/Speicherstadt/bausteine/releases/download/einvoice-vX.Y.Z/einvoice.tgz
```

The package ships TypeScript sources for Bun and bundlers such as Vite. It depends only on `pdf-lib` and `fast-xml-parser` (zero Node built-ins; runs in browsers, Bun, and Node).
