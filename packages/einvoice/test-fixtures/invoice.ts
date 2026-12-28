import type { Invoice, Party } from "../src/model.ts";

/* Small hand-built invoice as another app would construct from its own data */

function party(name: string, street: string): Party {
  return {
    "cbc:EndpointID": `${name.toLowerCase().replace(/\W/g, "")}@example.org`,
    "cbc:EndpointID@schemeID": "EM",
    "cac:PostalAddress": { "cbc:StreetName": street, "cbc:CityName": "Hamburg", "cbc:PostalZone": "20457", "cac:Country": { "cbc:IdentificationCode": "DE" } },
    "cac:PartyLegalEntity": { "cbc:RegistrationName": name },
  };
}

const VAT_19 = { "cbc:ID": "S", "cbc:Percent": "19", "cac:TaxScheme": { "cbc:ID": "VAT" } };

export const invoice: Invoice = {
  "cbc:ID": "RE-2026-0001",
  "cbc:IssueDate": "2026-11-30",
  "cbc:DueDate": "2026-12-14",
  "cbc:InvoiceTypeCode": "380",
  "cbc:DocumentCurrencyCode": "EUR",
  "cbc:BuyerReference": "04011000-12345-34",
  "cac:AccountingSupplierParty": {
    "cac:Party": {
      ...party("Muster & Söhne GmbH", "Speicherstadt 1"),
      "cac:PartyTaxScheme": { "cbc:CompanyID": "DE123456789", "cac:TaxScheme": { "cbc:ID": "VAT" } },
    },
  },
  "cac:AccountingCustomerParty": { "cac:Party": party("Kunde AG", "Hafenstraße 2") },
  "cac:PaymentMeans": [
    { "cbc:PaymentMeansCode": "58", "cac:PayeeFinancialAccount": { "cbc:ID": "DE02120300000000202051", "cbc:Name": "Muster & Söhne GmbH" } },
  ],
  "cac:TaxTotal": [
    {
      "cbc:TaxAmount": "19.00",
      "cbc:TaxAmount@currencyID": "EUR",
      "cac:TaxSubtotal": [
        {
          "cbc:TaxableAmount": "100.00",
          "cbc:TaxableAmount@currencyID": "EUR",
          "cbc:TaxAmount": "19.00",
          "cbc:TaxAmount@currencyID": "EUR",
          "cac:TaxCategory": VAT_19,
        },
      ],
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
      "cac:Item": { "cbc:Name": "Beratung <vor Ort>", "cac:ClassifiedTaxCategory": VAT_19 },
      "cac:Price": { "cbc:PriceAmount": "50.00", "cbc:PriceAmount@currencyID": "EUR" },
    },
  ],
};
