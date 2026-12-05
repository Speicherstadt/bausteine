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
} from "./lesen-baum.ts";
import type { IncomingBuyer, IncomingInvoice, IncomingLine, IncomingSeller, IncomingTax, PrecedingInvoice } from "./lesen-typen.ts";

/*
 * CII (UN/CEFACT Cross Industry Invoice) für ZUGFeRD 2, Factur-X und XRechnung CII; ZUGFeRD 1.0 (CrossIndustryDocument)
 * benennt Kopf, Handelsdaten und Positionen anders, deshalb je Stelle beide Pfade über first().
 */

/** Liest den Wurzelknoten eines CII-Dokuments; Gutschriften noch mit den Vorzeichen aus dem XML */
export function parseCii(root: unknown): IncomingInvoice {
  const header = first(root, ["ExchangedDocument"], ["HeaderExchangedDocument"]);
  const transaction = first(root, ["SupplyChainTradeTransaction"], ["SpecifiedSupplyChainTradeTransaction"]);
  if (!header || !transaction) throw new EInvoiceParseError("CII-Dokument ohne Kopf oder Handelsdaten");
  const agreement = first(transaction, ["ApplicableHeaderTradeAgreement"], ["ApplicableSupplyChainTradeAgreement"]);
  const delivery = first(transaction, ["ApplicableHeaderTradeDelivery"], ["ApplicableSupplyChainTradeDelivery"]);
  const settlement = first(transaction, ["ApplicableHeaderTradeSettlement"], ["ApplicableSupplyChainTradeSettlement"]);
  const sums = first(settlement, ["SpecifiedTradeSettlementHeaderMonetarySummation"], ["SpecifiedTradeSettlementMonetarySummation"]);

  const typeCode = textAt(header, "TypeCode") ?? "380";
  const currency = required(textAt(settlement, "InvoiceCurrencyCode"), "Währung");
  const iban = compact(textAt(settlement, "SpecifiedTradeSettlementPaymentMeans", "PayeePartyCreditorFinancialAccount", "IBANID"));
  // Die Reihenfolge entscheidet, welchen Mangel der Fehler nennt: erst Parteien, Steuern und Positionen, dann Summen und Kopf
  const seller = ciiSeller(one(agreement, "SellerTradeParty"), iban);
  const buyer = ciiBuyer(one(agreement, "BuyerTradeParty"));
  const taxes = ciiTaxes(settlement);
  const lines = all(transaction, "IncludedSupplyChainTradeLineItem").map(ciiLine);

  const net = cents(required(textAt(sums, "TaxBasisTotalAmount"), "Nettosumme"));
  const taxText = amountIn(all(sums, "TaxTotalAmount"), currency);
  const gross = cents(required(textAt(sums, "GrandTotalAmount"), "Gesamtbetrag"));
  const dueText = textAt(sums, "DuePayableAmount");
  const deliveryDate = isoDate(textAt(delivery, "ActualDeliverySupplyChainEvent", "OccurrenceDateTime", "DateTimeString"));
  const period = one(settlement, "BillingSpecifiedPeriod");

  return {
    syntax: "cii",
    typeCode,
    isCreditNote: CREDIT_NOTE_CODES.has(typeCode),
    number: required(textAt(header, "ID"), "Rechnungsnummer"),
    issueDate: required(isoDate(textAt(header, "IssueDateTime", "DateTimeString")), "Rechnungsdatum"),
    dueDate: isoDate(textAt(settlement, "SpecifiedTradePaymentTerms", "DueDateDateTime", "DateTimeString")),
    currency,
    seller,
    buyer,
    buyerReference: textAt(agreement, "BuyerReference"),
    buyerOrderReference: ciiOrderReference(agreement, "BuyerOrderReferencedDocument"),
    sellerOrderReference: ciiOrderReference(agreement, "SellerOrderReferencedDocument"),
    serviceFrom: isoDate(textAt(period, "StartDateTime", "DateTimeString")) ?? deliveryDate,
    serviceTo: isoDate(textAt(period, "EndDateTime", "DateTimeString")) ?? deliveryDate,
    taxes,
    net,
    tax: taxText !== undefined ? cents(taxText) : taxes.reduce((sum, t) => sum + t.tax, 0),
    gross,
    duePayable: dueText !== undefined ? cents(dueText) : gross,
    lines,
    paymentReference: textAt(settlement, "PaymentReference"),
    iban,
    paymentTerms: textsAt(settlement, "SpecifiedTradePaymentTerms", "Description"),
    precedingInvoices: ciiPreceding(settlement),
  };
}

/** Bestellnummer (BT-13) und Auftragsnummer (BT-14): IssuerAssignedID, in ZUGFeRD 1.0 ID */
function ciiOrderReference(agreement: unknown, document: string): string | undefined {
  return textAt(agreement, document, "IssuerAssignedID") ?? textAt(agreement, document, "ID");
}

/** Verkäufer (BG-4): USt-IdNr. (BT-31) mit schemeID VA, Steuernummer (BT-32) mit FC */
function ciiSeller(sellerNode: unknown, iban: string | undefined): IncomingSeller {
  const registrations = all(sellerNode, "SpecifiedTaxRegistration", "ID");
  const registration = (scheme: string) => text(registrations.find((r) => attr(r, "schemeID") === scheme));
  const address = one(sellerNode, "PostalTradeAddress");
  const electronic = one(sellerNode, "URIUniversalCommunication", "URIID");
  return {
    name: required(textAt(sellerNode, "Name"), "Name des Verkäufers"),
    ustId: registration("VA"),
    steuernummer: registration("FC"),
    strasse: textAt(address, "LineOne"),
    plz: textAt(address, "PostcodeCode"),
    ort: textAt(address, "CityName"),
    land: textAt(address, "CountryID"),
    email:
      textAt(sellerNode, "DefinedTradeContact", "EmailURIUniversalCommunication", "URIID") ??
      (attr(electronic, "schemeID") === "EM" ? text(electronic) : undefined),
    iban,
  };
}

function ciiBuyer(buyerNode: unknown): IncomingBuyer {
  const buyerVat = text(all(buyerNode, "SpecifiedTaxRegistration", "ID").find((r) => attr(r, "schemeID") === "VA"));
  return { name: textAt(buyerNode, "Name"), ustId: buyerVat };
}

function ciiTaxes(settlement: unknown): IncomingTax[] {
  return all(settlement, "ApplicableTradeTax")
    .filter((t) => (textAt(t, "TypeCode") ?? "VAT") === "VAT")
    .map((t) => ({
      rate: basisPoints(textAt(t, "RateApplicablePercent") ?? textAt(t, "ApplicablePercent")),
      category: textAt(t, "CategoryCode") ?? "S",
      base: cents(required(textAt(t, "BasisAmount"), "Steuerbasis")),
      tax: cents(required(textAt(t, "CalculatedAmount"), "Steuerbetrag")),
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

/** BG-3 in CII: InvoiceReferencedDocument mit IssuerAssignedID (BT-25) und FormattedIssueDateTime (BT-26) */
function ciiPreceding(settlement: unknown): PrecedingInvoice[] | undefined {
  return preceding(
    all(settlement, "InvoiceReferencedDocument").map((ref) => ({
      number: textAt(ref, "IssuerAssignedID"),
      issueDate: isoDate(textAt(ref, "FormattedIssueDateTime", "DateTimeString")),
    })),
  );
}
