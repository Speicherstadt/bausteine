import {
  all,
  amountIn,
  attr,
  basisPoints,
  CREDIT_NOTE_CODES,
  cents,
  compact,
  isoDate,
  millis,
  one,
  preceding,
  required,
  roundedCents,
  text,
  textAt,
  textsAt,
} from "./lesen-baum.ts";
import type { IncomingBuyer, IncomingInvoice, IncomingLine, IncomingSeller, IncomingTax, PrecedingInvoice } from "./lesen-typen.ts";

/** Liest den Wurzelknoten eines UBL-Dokuments (Invoice oder CreditNote); Gutschriften noch mit den Vorzeichen aus dem XML */
export function parseUbl(root: unknown, creditNote: boolean): IncomingInvoice {
  const typeCode = textAt(root, creditNote ? "CreditNoteTypeCode" : "InvoiceTypeCode") ?? (creditNote ? "381" : "380");
  const currency = required(textAt(root, "DocumentCurrencyCode"), "Währung");
  const paymentMeans = all(root, "PaymentMeans");
  const iban = compact(paymentMeans.map((m) => textAt(m, "PayeeFinancialAccount", "ID")).find(Boolean));
  // Die Reihenfolge entscheidet, welchen Mangel der Fehler nennt: erst Parteien, Steuern und Positionen, dann Summen und Kopf
  const seller = ublSeller(one(root, "AccountingSupplierParty", "Party"), iban);
  const buyer = ublBuyer(one(root, "AccountingCustomerParty", "Party"));
  const taxes = ublTaxes(root);
  const lines = all(root, creditNote ? "CreditNoteLine" : "InvoiceLine").map((line) => ublLine(line, creditNote));

  const totals = one(root, "LegalMonetaryTotal");
  const gross = cents(required(textAt(totals, "TaxInclusiveAmount"), "Gesamtbetrag"));
  const taxText = amountIn(
    all(root, "TaxTotal").map((t) => one(t, "TaxAmount")),
    currency,
  );
  const payable = textAt(totals, "PayableAmount");
  const deliveryDate = isoDate(textAt(root, "Delivery", "ActualDeliveryDate"));
  const period = one(root, "InvoicePeriod");

  return {
    syntax: "ubl",
    typeCode,
    isCreditNote: creditNote || CREDIT_NOTE_CODES.has(typeCode),
    number: required(textAt(root, "ID"), "Rechnungsnummer"),
    issueDate: required(isoDate(textAt(root, "IssueDate")), "Rechnungsdatum"),
    dueDate: isoDate(textAt(root, "DueDate") ?? paymentMeans.map((m) => textAt(m, "PaymentDueDate")).find(Boolean)),
    currency,
    seller,
    buyer,
    buyerReference: textAt(root, "BuyerReference"),
    buyerOrderReference: ublBuyerOrderReference(root),
    sellerOrderReference: textAt(root, "OrderReference", "SalesOrderID"),
    serviceFrom: isoDate(textAt(period, "StartDate")) ?? deliveryDate,
    serviceTo: isoDate(textAt(period, "EndDate")) ?? deliveryDate,
    taxes,
    net: cents(required(textAt(totals, "TaxExclusiveAmount"), "Nettosumme")),
    tax: taxText !== undefined ? cents(taxText) : taxes.reduce((sum, t) => sum + t.tax, 0),
    gross,
    duePayable: payable !== undefined ? cents(payable) : gross,
    lines,
    paymentReference: paymentMeans.map((m) => textAt(m, "PaymentID")).find(Boolean),
    iban,
    paymentTerms: textsAt(root, "PaymentTerms", "Note"),
    precedingInvoices: ublPreceding(root),
  };
}

/** Bestellnummer (BT-13): UBL verlangt cbc:ID in cac:OrderReference, „NA“ steht dort für eine fehlende Bestellnummer */
function ublBuyerOrderReference(root: unknown): string | undefined {
  const id = textAt(root, "OrderReference", "ID");
  return id === "NA" ? undefined : id;
}

/** Verkäufer (BG-4): USt-IdNr. (BT-31) im PartyTaxScheme mit TaxScheme VAT, Steuernummer (BT-32) im anderen */
function ublSeller(party: unknown, iban: string | undefined): IncomingSeller {
  const taxSchemes = all(party, "PartyTaxScheme");
  const vat = taxSchemes.find((s) => textAt(s, "TaxScheme", "ID") === "VAT");
  const other = taxSchemes.find((s) => s !== vat);
  const address = one(party, "PostalAddress");
  const endpoint = one(party, "EndpointID");
  return {
    name: required(textAt(party, "PartyLegalEntity", "RegistrationName") ?? textAt(party, "PartyName", "Name"), "Name des Verkäufers"),
    ustId: textAt(vat, "CompanyID"),
    steuernummer: textAt(other, "CompanyID"),
    strasse: textAt(address, "StreetName"),
    plz: textAt(address, "PostalZone"),
    ort: textAt(address, "CityName"),
    land: textAt(address, "Country", "IdentificationCode"),
    email: textAt(party, "Contact", "ElectronicMail") ?? (attr(endpoint, "schemeID") === "EM" ? text(endpoint) : undefined),
    iban,
  };
}

function ublBuyer(customer: unknown): IncomingBuyer {
  const customerVat = all(customer, "PartyTaxScheme").find((s) => textAt(s, "TaxScheme", "ID") === "VAT");
  return {
    name: textAt(customer, "PartyLegalEntity", "RegistrationName") ?? textAt(customer, "PartyName", "Name"),
    ustId: textAt(customerVat, "CompanyID"),
  };
}

function ublTaxes(root: unknown): IncomingTax[] {
  return all(root, "TaxTotal", "TaxSubtotal").map((t) => ({
    rate: basisPoints(textAt(t, "TaxCategory", "Percent") ?? textAt(t, "Percent")),
    category: textAt(t, "TaxCategory", "ID") ?? "S",
    base: cents(required(textAt(t, "TaxableAmount"), "Steuerbasis")),
    tax: cents(required(textAt(t, "TaxAmount"), "Steuerbetrag")),
  }));
}

function ublLine(line: unknown, creditNote: boolean): IncomingLine {
  const quantity = one(line, creditNote ? "CreditedQuantity" : "InvoicedQuantity");
  return {
    description: textAt(line, "Item", "Name") ?? textAt(line, "Item", "Description") ?? "",
    quantity: millis(text(quantity)),
    unitCode: attr(quantity, "unitCode"),
    net: roundedCents(textAt(line, "LineExtensionAmount") ?? "0"),
    taxRate: basisPoints(textAt(line, "Item", "ClassifiedTaxCategory", "Percent")),
  };
}

/** BG-3 in UBL: cac:BillingReference/cac:InvoiceDocumentReference mit cbc:ID (BT-25) und cbc:IssueDate (BT-26) */
function ublPreceding(root: unknown): PrecedingInvoice[] | undefined {
  return preceding(
    all(root, "BillingReference", "InvoiceDocumentReference").map((ref) => ({ number: textAt(ref, "ID"), issueDate: isoDate(textAt(ref, "IssueDate")) })),
  );
}
