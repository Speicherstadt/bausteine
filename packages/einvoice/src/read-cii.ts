import {
  all,
  amountIn,
  attr,
  basisPoints,
  CREDIT_NOTE_CODES,
  cents,
  compact,
  EInvoiceParseError,
  first,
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

/*
 * CII (UN/CEFACT Cross Industry Invoice) for ZUGFeRD 2, Factur-X, and XRechnung CII; ZUGFeRD 1.0 (CrossIndustryDocument)
 * names header, trade transaction, and line items differently, so each lookup tries both paths via first().
 */

/** Parses the root node of a CII document; credit notes still carry the XML's original signs */
export function parseCii(root: unknown): IncomingInvoice {
  const header = first(root, ["ExchangedDocument"], ["HeaderExchangedDocument"]);
  const transaction = first(root, ["SupplyChainTradeTransaction"], ["SpecifiedSupplyChainTradeTransaction"]);
  if (!header || !transaction) throw new EInvoiceParseError("CII document missing header or trade transaction");
  const agreement = first(transaction, ["ApplicableHeaderTradeAgreement"], ["ApplicableSupplyChainTradeAgreement"]);
  const delivery = first(transaction, ["ApplicableHeaderTradeDelivery"], ["ApplicableSupplyChainTradeDelivery"]);
  const settlement = first(transaction, ["ApplicableHeaderTradeSettlement"], ["ApplicableSupplyChainTradeSettlement"]);
  const sums = first(settlement, ["SpecifiedTradeSettlementHeaderMonetarySummation"], ["SpecifiedTradeSettlementMonetarySummation"]);

  const typeCode = textAt(header, "TypeCode") ?? "380";
  const currency = required(textAt(settlement, "InvoiceCurrencyCode"), "currency");
  const iban = compact(textAt(settlement, "SpecifiedTradeSettlementPaymentMeans", "PayeePartyCreditorFinancialAccount", "IBANID"));
  // Order determines which missing field is reported first: parties, taxes, and lines, then totals and header
  const seller = ciiSeller(one(agreement, "SellerTradeParty"), iban);
  const buyer = ciiBuyer(one(agreement, "BuyerTradeParty"));
  const taxes = ciiTaxes(settlement);
  const lines = all(transaction, "IncludedSupplyChainTradeLineItem").map(ciiLine);

  const net = cents(required(textAt(sums, "TaxBasisTotalAmount"), "net total"));
  const taxText = amountIn(all(sums, "TaxTotalAmount"), currency);
  const gross = cents(required(textAt(sums, "GrandTotalAmount"), "gross total"));
  const dueText = textAt(sums, "DuePayableAmount");
  const deliveryDate = isoDate(textAt(delivery, "ActualDeliverySupplyChainEvent", "OccurrenceDateTime", "DateTimeString"));
  const period = one(settlement, "BillingSpecifiedPeriod");
  const invoicedObject = ciiAdditionalDocument(agreement, "130");

  return {
    syntax: "cii",
    typeCode,
    isCreditNote: CREDIT_NOTE_CODES.has(typeCode),
    number: required(textAt(header, "ID"), "invoice number"),
    issueDate: required(isoDate(textAt(header, "IssueDateTime", "DateTimeString")), "issue date"),
    dueDate: isoDate(textAt(settlement, "SpecifiedTradePaymentTerms", "DueDateDateTime", "DateTimeString")),
    currency,
    seller,
    buyer,
    buyerReference: textAt(agreement, "BuyerReference"),
    buyerOrderReference: ciiReferencedDocument(agreement, "BuyerOrderReferencedDocument"),
    sellerOrderReference: ciiReferencedDocument(agreement, "SellerOrderReferencedDocument"),
    despatchAdviceReference: ciiReferencedDocument(delivery, "DespatchAdviceReferencedDocument"),
    receivingAdviceReference: ciiReferencedDocument(delivery, "ReceivingAdviceReferencedDocument"),
    projectReference: textAt(agreement, "SpecifiedProcuringProject", "ID"),
    contractReference: ciiReferencedDocument(agreement, "ContractReferencedDocument"),
    tenderReference: ciiReferencedDocument(ciiAdditionalDocument(agreement, "50")),
    invoicedObjectIdentifier: ciiReferencedDocument(invoicedObject),
    invoicedObjectScheme: textAt(invoicedObject, "ReferenceTypeCode"),
    buyerAccountingReference: textAt(settlement, "ReceivableSpecifiedTradeAccountingAccount", "ID"),
    serviceFrom: isoDate(textAt(period, "StartDateTime", "DateTimeString")) ?? deliveryDate,
    serviceTo: isoDate(textAt(period, "EndDateTime", "DateTimeString")) ?? deliveryDate,
    taxes,
    net,
    tax: taxText !== undefined ? cents(taxText) : taxes.reduce((sum, t) => sum + t.tax, 0),
    gross,
    rounding: cents(textAt(sums, "RoundingAmount") ?? "0"),
    duePayable: dueText !== undefined ? cents(dueText) : gross,
    lines,
    paymentReference: textAt(settlement, "PaymentReference"),
    iban,
    paymentTerms: textsAt(settlement, "SpecifiedTradePaymentTerms", "Description"),
    precedingInvoices: ciiPreceding(settlement),
  };
}

/**
 * Contract (BT-12), purchase order (BT-13), sales order (BT-14), receiving (BT-15) and despatch advice (BT-16):
 * IssuerAssignedID, or ID in ZUGFeRD 1.0.
 * ZUGFeRD 1.0 predates EN 16931 and has no BT numbers; the mapping follows the element name. Its schema
 * (ZF_10/ZUGFeRD1p0_urn_un_unece_uncefact_data_standard_ReusableAggregateBusinessInformationEntity_12.xsd in
 * ZUGFeRD/mustangproject @ 8257b1d, validator/src/main/resources/schema) has SupplyChainTradeDeliveryType (the
 * ApplicableSupplyChainTradeDelivery of the transaction) with DespatchAdviceReferencedDocument of ReferencedDocumentType, which has ID.
 * Not read: its DeliveryNoteReferencedDocument (the delivery note), which is not BT-16: EN 16931 does not allow it in the CII header
 * (CII-SR-335 in EN16931-CII-syntax.sch).
 */
function ciiReferencedDocument(parent: unknown, ...document: string[]): string | undefined {
  return textAt(parent, ...document, "IssuerAssignedID") ?? textAt(parent, ...document, "ID");
}

/** AdditionalReferencedDocument by UNTDID 1001 type: 50 tender or lot (BT-17), 130 invoiced object (BT-18), 916 is BG-24 */
function ciiAdditionalDocument(agreement: unknown, typeCode: "50" | "130"): unknown {
  return all(agreement, "AdditionalReferencedDocument").find((document) => textAt(document, "TypeCode") === typeCode);
}

/** Seller (BG-4): VAT ID (BT-31) with schemeID VA, tax number (BT-32) with FC */
function ciiSeller(sellerNode: unknown, iban: string | undefined): IncomingSeller {
  const registrations = all(sellerNode, "SpecifiedTaxRegistration", "ID");
  const registration = (scheme: string) => text(registrations.find((r) => attr(r, "schemeID") === scheme));
  const address = one(sellerNode, "PostalTradeAddress");
  const electronic = one(sellerNode, "URIUniversalCommunication", "URIID");
  return {
    name: required(textAt(sellerNode, "Name"), "seller name"),
    vatId: registration("VA"),
    taxNumber: registration("FC"),
    street: textAt(address, "LineOne"),
    postalCode: textAt(address, "PostcodeCode"),
    city: textAt(address, "CityName"),
    country: textAt(address, "CountryID"),
    email:
      textAt(sellerNode, "DefinedTradeContact", "EmailURIUniversalCommunication", "URIID") ??
      (attr(electronic, "schemeID") === "EM" ? text(electronic) : undefined),
    iban,
  };
}

function ciiBuyer(buyerNode: unknown): IncomingBuyer {
  const buyerVat = text(all(buyerNode, "SpecifiedTaxRegistration", "ID").find((r) => attr(r, "schemeID") === "VA"));
  return { name: textAt(buyerNode, "Name"), vatId: buyerVat };
}

function ciiTaxes(settlement: unknown): IncomingTax[] {
  return all(settlement, "ApplicableTradeTax")
    .filter((t) => (textAt(t, "TypeCode") ?? "VAT") === "VAT")
    .map((t) => ({
      rate: basisPoints(textAt(t, "RateApplicablePercent") ?? textAt(t, "ApplicablePercent")),
      category: textAt(t, "CategoryCode") ?? "S",
      base: cents(required(textAt(t, "BasisAmount"), "taxable amount")),
      tax: cents(required(textAt(t, "CalculatedAmount"), "tax amount")),
    }));
}

function ciiLine(item: unknown): IncomingLine {
  const lineSettlement = first(item, ["SpecifiedLineTradeSettlement"], ["SpecifiedSupplyChainTradeSettlement"]);
  const quantity = one(first(item, ["SpecifiedLineTradeDelivery"], ["SpecifiedSupplyChainTradeDelivery"]), "BilledQuantity");
  const lineTax = one(lineSettlement, "ApplicableTradeTax");
  return {
    description: textAt(item, "SpecifiedTradeProduct", "Name") ?? textAt(item, "SpecifiedTradeProduct", "Description") ?? "",
    quantity: millis(text(quantity)),
    unitCode: attr(quantity, "unitCode"),
    net: roundedCents(
      textAt(lineSettlement, "SpecifiedTradeSettlementLineMonetarySummation", "LineTotalAmount") ??
        textAt(lineSettlement, "SpecifiedTradeSettlementMonetarySummation", "LineTotalAmount") ??
        "0",
    ),
    taxRate: basisPoints(textAt(lineTax, "RateApplicablePercent") ?? textAt(lineTax, "ApplicablePercent")),
  };
}

/** BG-3 in CII: InvoiceReferencedDocument with IssuerAssignedID (BT-25) and FormattedIssueDateTime (BT-26) */
function ciiPreceding(settlement: unknown): PrecedingInvoice[] | undefined {
  return preceding(
    all(settlement, "InvoiceReferencedDocument").map((ref) => ({
      number: textAt(ref, "IssuerAssignedID"),
      issueDate: isoDate(textAt(ref, "FormattedIssueDateTime", "DateTimeString")),
    })),
  );
}
