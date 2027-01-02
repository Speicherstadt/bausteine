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
} from "./read-tree.ts";
import type { IncomingBuyer, IncomingInvoice, IncomingLine, IncomingSeller, IncomingTax, PrecedingInvoice } from "./read-types.ts";

/** Parses the root node of a UBL document (Invoice or CreditNote); credit notes still carry the XML's original signs */
export function parseUbl(root: unknown, creditNote: boolean): IncomingInvoice {
  const typeCode = textAt(root, creditNote ? "CreditNoteTypeCode" : "InvoiceTypeCode") ?? (creditNote ? "381" : "380");
  const currency = required(textAt(root, "DocumentCurrencyCode"), "currency");
  const paymentMeans = all(root, "PaymentMeans");
  const iban = compact(paymentMeans.map((m) => textAt(m, "PayeeFinancialAccount", "ID")).find(Boolean));
  // Order determines which missing field is reported first: parties, taxes, and lines, then totals and header
  const seller = ublSeller(one(root, "AccountingSupplierParty", "Party"), iban);
  const buyer = ublBuyer(one(root, "AccountingCustomerParty", "Party"));
  const taxes = ublTaxes(root);
  const lines = all(root, creditNote ? "CreditNoteLine" : "InvoiceLine").map((line) => ublLine(line, creditNote));

  const totals = one(root, "LegalMonetaryTotal");
  const gross = cents(required(textAt(totals, "TaxInclusiveAmount"), "gross total"));
  const taxText = amountIn(
    all(root, "TaxTotal").map((t) => one(t, "TaxAmount")),
    currency,
  );
  const payable = textAt(totals, "PayableAmount");
  const deliveryDate = isoDate(textAt(root, "Delivery", "ActualDeliveryDate"));
  const period = one(root, "InvoicePeriod");
  const invoicedObject = ublAdditionalDocument(root, "130");

  return {
    syntax: "ubl",
    typeCode,
    isCreditNote: creditNote || CREDIT_NOTE_CODES.has(typeCode),
    number: required(textAt(root, "ID"), "invoice number"),
    issueDate: required(isoDate(textAt(root, "IssueDate")), "issue date"),
    dueDate: isoDate(textAt(root, "DueDate") ?? paymentMeans.map((m) => textAt(m, "PaymentDueDate")).find(Boolean)),
    currency,
    seller,
    buyer,
    buyerReference: textAt(root, "BuyerReference"),
    buyerOrderReference: ublBuyerOrderReference(root),
    sellerOrderReference: textAt(root, "OrderReference", "SalesOrderID"),
    despatchAdviceReference: textAt(root, "DespatchDocumentReference", "ID"),
    receivingAdviceReference: textAt(root, "ReceiptDocumentReference", "ID"),
    projectReference: textAt(root, "ProjectReference", "ID") ?? (creditNote ? textAt(ublAdditionalDocument(root, "50"), "ID") : undefined),
    contractReference: textAt(root, "ContractDocumentReference", "ID"),
    tenderReference: textAt(root, "OriginatorDocumentReference", "ID"),
    invoicedObjectIdentifier: textAt(invoicedObject, "ID"),
    invoicedObjectScheme: attr(one(invoicedObject, "ID"), "schemeID"),
    buyerAccountingReference: textAt(root, "AccountingCost"),
    serviceFrom: isoDate(textAt(period, "StartDate")) ?? deliveryDate,
    serviceTo: isoDate(textAt(period, "EndDate")) ?? deliveryDate,
    taxes,
    net: cents(required(textAt(totals, "TaxExclusiveAmount"), "net total")),
    tax: taxText !== undefined ? cents(taxText) : taxes.reduce((sum, t) => sum + t.tax, 0),
    gross,
    rounding: cents(textAt(totals, "PayableRoundingAmount") ?? "0"),
    duePayable: payable !== undefined ? cents(payable) : gross,
    lines,
    paymentReference: paymentMeans.map((m) => textAt(m, "PaymentID")).find(Boolean),
    iban,
    paymentTerms: textsAt(root, "PaymentTerms", "Note"),
    precedingInvoices: ublPreceding(root),
  };
}

/** Purchase order reference (BT-13): UBL requires cbc:ID inside cac:OrderReference; "NA" stands for an absent order number */
function ublBuyerOrderReference(root: unknown): string | undefined {
  const id = textAt(root, "OrderReference", "ID");
  return id === "NA" ? undefined : id;
}

/** AdditionalDocumentReference by type: 130 invoiced object (BT-18), 50 project (BT-11) of a credit note; without a type it is BG-24 */
function ublAdditionalDocument(root: unknown, typeCode: "50" | "130"): unknown {
  return all(root, "AdditionalDocumentReference").find((document) => textAt(document, "DocumentTypeCode") === typeCode);
}

/** Seller (BG-4): VAT ID (BT-31) in PartyTaxScheme with TaxScheme VAT, tax number (BT-32) in the other */
function ublSeller(party: unknown, iban: string | undefined): IncomingSeller {
  const taxSchemes = all(party, "PartyTaxScheme");
  const vat = taxSchemes.find((s) => textAt(s, "TaxScheme", "ID") === "VAT");
  const other = taxSchemes.find((s) => s !== vat);
  const address = one(party, "PostalAddress");
  const endpoint = one(party, "EndpointID");
  return {
    name: required(textAt(party, "PartyLegalEntity", "RegistrationName") ?? textAt(party, "PartyName", "Name"), "seller name"),
    vatId: textAt(vat, "CompanyID"),
    taxNumber: textAt(other, "CompanyID"),
    street: textAt(address, "StreetName"),
    postalCode: textAt(address, "PostalZone"),
    city: textAt(address, "CityName"),
    country: textAt(address, "Country", "IdentificationCode"),
    email: textAt(party, "Contact", "ElectronicMail") ?? (attr(endpoint, "schemeID") === "EM" ? text(endpoint) : undefined),
    iban,
  };
}

function ublBuyer(customer: unknown): IncomingBuyer {
  const customerVat = all(customer, "PartyTaxScheme").find((s) => textAt(s, "TaxScheme", "ID") === "VAT");
  return {
    name: textAt(customer, "PartyLegalEntity", "RegistrationName") ?? textAt(customer, "PartyName", "Name"),
    vatId: textAt(customerVat, "CompanyID"),
  };
}

function ublTaxes(root: unknown): IncomingTax[] {
  return all(root, "TaxTotal", "TaxSubtotal").map((t) => ({
    rate: basisPoints(textAt(t, "TaxCategory", "Percent") ?? textAt(t, "Percent")),
    category: textAt(t, "TaxCategory", "ID") ?? "S",
    base: cents(required(textAt(t, "TaxableAmount"), "taxable amount")),
    tax: cents(required(textAt(t, "TaxAmount"), "tax amount")),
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

/** BG-3 in UBL: cac:BillingReference/cac:InvoiceDocumentReference with cbc:ID (BT-25) and cbc:IssueDate (BT-26) */
function ublPreceding(root: unknown): PrecedingInvoice[] | undefined {
  return preceding(
    all(root, "BillingReference", "InvoiceDocumentReference").map((ref) => ({ number: textAt(ref, "ID"), issueDate: isoDate(textAt(ref, "IssueDate")) })),
  );
}
