import type {
  AdditionalDocumentReference,
  Address,
  Allowance,
  DocumentAllowance,
  DocumentReference,
  Invoice,
  InvoiceLine as Line,
  InvoicedObjectReference,
  Party,
  PaymentMeans,
  TaxCategory,
  TaxSubtotal,
} from "./model.ts";
import { assertPayeeHasName, orderLineId } from "./model.ts";
import { el, elIf, txt, type XmlElement, xmlDocument } from "./xml-tree.ts";

/*
 * CII (UN/CEFACT Cross Industry Invoice D16B) for XRechnung CII and Factur-X EN 16931, from the EN 16931 invoice model
 * in UBL names (model.ts). Element order follows CrossIndustryInvoice_100pD16B.xsd (KoSIT,
 * validator-configuration-xrechnung) and FACTUR-X_EN16931.xsd; field mapping follows EN 16931-1 with syntax bindings
 * EN 16931-3-3 (CII) and EN 16931-3-2 (UBL).
 */

/** Profile identifier in BT-24 */
export type CiiProfile = "xrechnung" | "factur-x";

const GUIDELINE: Record<CiiProfile, string> = {
  xrechnung: "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
  "factur-x": "urn:cen.eu:en16931:2017",
};

/** BT-23: business process (PEPPOL BIS Billing 3.0) */
const BUSINESS_PROCESS = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0";

const ROOT_ATTRIBUTES = {
  "xmlns:xsi": "http://www.w3.org/2001/XMLSchema-instance",
  "xsi:schemaLocation":
    "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100 ../schema/D16B%20SCRDM%20(Subset)/uncoupled%20clm/CII/uncefact/data/standard/CrossIndustryInvoice_100pD16B.xsd",
  "xmlns:qdt": "urn:un:unece:uncefact:data:standard:QualifiedDataType:100",
  "xmlns:udt": "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
  "xmlns:rsm": "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
  "xmlns:ram": "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
};

/** Normalizes a single object or array to an array */
function list<T>(value: T | T[] | undefined): T[] {
  if (value === undefined) return [];
  return Array.isArray(value) ? value : [value];
}

/** 2026-10-02 → 20261002 (format 102 per UNTDID 2379) */
function date(name: string, value: string | undefined, prefix = "udt"): XmlElement | null {
  if (!value) return null;
  return el(name, [txt(`${prefix}:DateTimeString`, value.replace(/-/g, ""), { format: "102" })]);
}

/** Tax category and rate of a line or allowance (BT-151/BT-152, BT-95/BT-96) */
function tradeTax(name: string, category: TaxCategory) {
  return el(name, [txt("ram:TypeCode", "VAT"), txt("ram:CategoryCode", category["cbc:ID"]), txt("ram:RateApplicablePercent", category["cbc:Percent"])]);
}

/** Allowance (BG-20 at document level with tax category, BG-27 at line level without) */
function allowanceCharge(allowance: Allowance | DocumentAllowance) {
  const category = "cac:TaxCategory" in allowance ? allowance["cac:TaxCategory"] : null;
  return el("ram:SpecifiedTradeAllowanceCharge", [
    el("ram:ChargeIndicator", [txt("udt:Indicator", allowance["cbc:ChargeIndicator"])]),
    txt("ram:CalculationPercent", allowance["cbc:MultiplierFactorNumeric"]),
    txt("ram:BasisAmount", allowance["cbc:BaseAmount"]),
    txt("ram:ActualAmount", allowance["cbc:Amount"]),
    txt("ram:ReasonCode", allowance["cbc:AllowanceChargeReasonCode"]),
    txt("ram:Reason", allowance["cbc:AllowanceChargeReason"]),
    category && tradeTax("ram:CategoryTradeTax", category),
  ]);
}

function lineItem(line: Line) {
  const item = line["cac:Item"];
  return el("ram:IncludedSupplyChainTradeLineItem", [
    el("ram:AssociatedDocumentLineDocument", [txt("ram:LineID", line["cbc:ID"])]),
    el("ram:SpecifiedTradeProduct", [
      txt("ram:SellerAssignedID", item["cac:SellersItemIdentification"]?.["cbc:ID"]),
      txt("ram:Name", item["cbc:Name"]),
      txt("ram:Description", item["cbc:Description"]),
    ]),
    el("ram:SpecifiedLineTradeAgreement", [
      elIf("ram:BuyerOrderReferencedDocument", [txt("ram:LineID", orderLineId(line))]),
      el("ram:NetPriceProductTradePrice", [txt("ram:ChargeAmount", line["cac:Price"]["cbc:PriceAmount"])]),
    ]),
    el("ram:SpecifiedLineTradeDelivery", [txt("ram:BilledQuantity", line["cbc:InvoicedQuantity"], { unitCode: line["cbc:InvoicedQuantity@unitCode"] })]),
    el("ram:SpecifiedLineTradeSettlement", [
      tradeTax("ram:ApplicableTradeTax", item["cac:ClassifiedTaxCategory"]),
      ...list(line["cac:AllowanceCharge"]).map(allowanceCharge),
      el("ram:SpecifiedTradeSettlementLineMonetarySummation", [txt("ram:LineTotalAmount", line["cbc:LineExtensionAmount"])]),
    ]),
  ]);
}

function postalAddress(address: Address | undefined) {
  if (!address) return null;
  return el("ram:PostalTradeAddress", [
    txt("ram:PostcodeCode", address["cbc:PostalZone"]),
    txt("ram:LineOne", address["cbc:StreetName"]),
    txt("ram:LineTwo", address["cbc:AdditionalStreetName"]),
    txt("ram:CityName", address["cbc:CityName"]),
    txt("ram:CountryID", address["cac:Country"]["cbc:IdentificationCode"]),
  ]);
}

/** UBL tax scheme (cac:TaxScheme) → CII schemeID: VAT → VA (VAT ID), FC (tax number) unchanged */
function taxRegistrations(party: Party) {
  return list(party["cac:PartyTaxScheme"]).map((scheme) =>
    el("ram:SpecifiedTaxRegistration", [
      txt("ram:ID", scheme["cbc:CompanyID"], { schemeID: scheme["cac:TaxScheme"]["cbc:ID"] === "VAT" ? "VA" : scheme["cac:TaxScheme"]["cbc:ID"] }),
    ]),
  );
}

/** Seller (BG-4) or buyer (BG-7); SEPA creditor ID (schemeID SEPA) is placed in BT-90 instead */
function tradeParty(name: string, party: Party) {
  const legal = party["cac:PartyLegalEntity"];
  const contact = party["cac:Contact"];
  const endpoint = party["cbc:EndpointID"];
  return el(name, [
    ...list(party["cac:PartyIdentification"])
      .filter((id) => !("cbc:ID@schemeID" in id))
      .map((id) => txt("ram:ID", id["cbc:ID"])),
    txt("ram:Name", legal["cbc:RegistrationName"]),
    txt("ram:Description", legal["cbc:CompanyLegalForm"]),
    elIf("ram:SpecifiedLegalOrganization", [txt("ram:ID", legal["cbc:CompanyID"])]),
    contact &&
      el("ram:DefinedTradeContact", [
        txt("ram:PersonName", contact["cbc:Name"]),
        contact["cbc:Telephone"] && el("ram:TelephoneUniversalCommunication", [txt("ram:CompleteNumber", contact["cbc:Telephone"])]),
        contact["cbc:ElectronicMail"] && el("ram:EmailURIUniversalCommunication", [txt("ram:URIID", contact["cbc:ElectronicMail"])]),
      ]),
    postalAddress(party["cac:PostalAddress"]),
    endpoint && el("ram:URIUniversalCommunication", [txt("ram:URIID", endpoint, { schemeID: party["cbc:EndpointID@schemeID"] })]),
    ...taxRegistrations(party),
  ]);
}

function agreement(invoice: Invoice) {
  const order = invoice["cac:OrderReference"];
  const buyerOrder = order?.["cbc:ID"] !== "NA" ? order?.["cbc:ID"] : undefined;
  return el("ram:ApplicableHeaderTradeAgreement", [
    txt("ram:BuyerReference", invoice["cbc:BuyerReference"]),
    tradeParty("ram:SellerTradeParty", invoice["cac:AccountingSupplierParty"]["cac:Party"]),
    tradeParty("ram:BuyerTradeParty", invoice["cac:AccountingCustomerParty"]["cac:Party"]),
    elIf("ram:SellerOrderReferencedDocument", [txt("ram:IssuerAssignedID", order?.["cbc:SalesOrderID"])]),
    elIf("ram:BuyerOrderReferencedDocument", [txt("ram:IssuerAssignedID", buyerOrder)]),
    referencedDocument("ram:ContractReferencedDocument", invoice["cac:ContractDocumentReference"]),
    referencedDocument("ram:AdditionalReferencedDocument", invoice["cac:OriginatorDocumentReference"], TENDER),
    ...list(invoice["cac:AdditionalDocumentReference"]).map(additionalDocument),
    procuringProject(invoice["cac:ProjectReference"]),
  ]);
}

/** Tender or lot (BT-17) in ram:AdditionalReferencedDocument, UNTDID 1001 (EN 16931-3-3) */
const TENDER = "50";

/** Document referenced by number, optionally with its UNTDID 1001 type code */
function referencedDocument(name: string, ref: DocumentReference | undefined, typeCode?: string) {
  return ref ? el(name, [txt("ram:IssuerAssignedID", ref["cbc:ID"]), txt("ram:TypeCode", typeCode)]) : null;
}

/** Project (BT-11): ProcuringProjectType requires a name, EN 16931-1 has none; the CEN example CII_example5.xml writes this one */
function procuringProject(ref: DocumentReference | undefined) {
  return ref ? el("ram:SpecifiedProcuringProject", [txt("ram:ID", ref["cbc:ID"]), txt("ram:Name", "Project reference")]) : null;
}

/**
 * Invoiced object (BT-18, TypeCode 130, scheme BT-18-1 as ReferenceTypeCode) or additional supporting document (BG-24,
 * TypeCode 916 "Related document") per EN 16931-3-3, elements in ReferencedDocumentType order. Placed after order
 * references and before project (HeaderTradeAgreementType).
 */
function additionalDocument(ref: AdditionalDocumentReference | InvoicedObjectReference) {
  if ("cbc:DocumentTypeCode" in ref) {
    return el("ram:AdditionalReferencedDocument", [
      txt("ram:IssuerAssignedID", ref["cbc:ID"]),
      txt("ram:TypeCode", ref["cbc:DocumentTypeCode"]),
      txt("ram:ReferenceTypeCode", ref["cbc:ID@schemeID"]),
    ]);
  }
  const file = ref["cac:Attachment"];
  return el("ram:AdditionalReferencedDocument", [
    txt("ram:IssuerAssignedID", ref["cbc:ID"]),
    txt("ram:TypeCode", "916"),
    txt("ram:Name", ref["cbc:DocumentDescription"]),
    txt("ram:AttachmentBinaryObject", file["cbc:EmbeddedDocumentBinaryObject"], {
      mimeCode: file["cbc:EmbeddedDocumentBinaryObject@mimeCode"],
      filename: file["cbc:EmbeddedDocumentBinaryObject@filename"],
    }),
  ]);
}

/** Delivery (BG-13): deliver-to party (BT-70) and address, delivery date (BT-72), despatch (BT-16) and receiving advice (BT-15); element is required even when empty */
function delivery(invoice: Invoice) {
  const delivered = invoice["cac:Delivery"];
  const location = list(delivered)[0]?.["cac:DeliveryLocation"]?.["cac:Address"];
  const name = list(delivered)[0]?.["cac:DeliveryParty"]?.["cac:PartyName"]["cbc:Name"];
  return el("ram:ApplicableHeaderTradeDelivery", [
    (location || name) && el("ram:ShipToTradeParty", [txt("ram:Name", name), postalAddress(location as Address | undefined)]),
    date("ram:ActualDeliverySupplyChainEvent", list(delivered)[0]?.["cbc:ActualDeliveryDate"]) &&
      el("ram:ActualDeliverySupplyChainEvent", [date("ram:OccurrenceDateTime", list(delivered)[0]?.["cbc:ActualDeliveryDate"])]),
    referencedDocument("ram:DespatchAdviceReferencedDocument", invoice["cac:DespatchDocumentReference"]),
    referencedDocument("ram:ReceivingAdviceReferencedDocument", invoice["cac:ReceiptDocumentReference"]),
  ]);
}

function paymentMeans(means: PaymentMeans) {
  const payee = means["cac:PayeeFinancialAccount"];
  const payer = means["cac:PaymentMandate"]?.["cac:PayerFinancialAccount"];
  return el("ram:SpecifiedTradeSettlementPaymentMeans", [
    txt("ram:TypeCode", means["cbc:PaymentMeansCode"]),
    payer && el("ram:PayerPartyDebtorFinancialAccount", [txt("ram:IBANID", payer["cbc:ID"])]),
    payee && el("ram:PayeePartyCreditorFinancialAccount", [txt("ram:IBANID", payee["cbc:ID"]), txt("ram:AccountName", payee["cbc:Name"])]),
    payee?.["cac:FinancialInstitutionBranch"] &&
      el("ram:PayeeSpecifiedCreditorFinancialInstitution", [txt("ram:BICID", payee["cac:FinancialInstitutionBranch"]["cbc:ID"])]),
  ]);
}

/** VAT breakdown (BG-23) */
function headerTax(subtotal: TaxSubtotal) {
  const category = subtotal["cac:TaxCategory"];
  return el("ram:ApplicableTradeTax", [
    txt("ram:CalculatedAmount", subtotal["cbc:TaxAmount"]),
    txt("ram:TypeCode", "VAT"),
    txt("ram:ExemptionReason", category["cbc:TaxExemptionReason"]),
    txt("ram:BasisAmount", subtotal["cbc:TaxableAmount"]),
    txt("ram:CategoryCode", category["cbc:ID"]),
    txt("ram:ExemptionReasonCode", category["cbc:TaxExemptionReasonCode"]),
    txt("ram:RateApplicablePercent", category["cbc:Percent"]),
  ]);
}

function settlement(invoice: Invoice) {
  const means = list(invoice["cac:PaymentMeans"]);
  const creditor = list(invoice["cac:AccountingSupplierParty"]["cac:Party"]["cac:PartyIdentification"]).find((id) => "cbc:ID@schemeID" in id);
  const period = invoice["cac:InvoicePeriod"];
  const totals = invoice["cac:LegalMonetaryTotal"];
  // BG-3: D16B HeaderTradeSettlementType allows at most one InvoiceReferencedDocument.
  const preceding = invoice["cac:BillingReference"]?.[0]?.["cac:InvoiceDocumentReference"];
  const mandate = means.find((m) => m["cac:PaymentMandate"])?.["cac:PaymentMandate"];
  return el("ram:ApplicableHeaderTradeSettlement", [
    txt("ram:CreditorReferenceID", creditor?.["cbc:ID"]),
    txt("ram:PaymentReference", means[0]?.["cbc:PaymentID"]),
    txt("ram:TaxCurrencyCode", invoice["cbc:TaxCurrencyCode"]),
    txt("ram:InvoiceCurrencyCode", invoice["cbc:DocumentCurrencyCode"]),
    elIf("ram:PayeeTradeParty", [txt("ram:Name", invoice["cac:PayeeParty"]?.["cac:PartyName"]["cbc:Name"])]),
    ...means.map(paymentMeans),
    ...invoice["cac:TaxTotal"].flatMap((total) => list(total["cac:TaxSubtotal"]).map(headerTax)),
    period &&
      el("ram:BillingSpecifiedPeriod", [
        date("ram:StartDateTime", list(period)[0]?.["cbc:StartDate"]),
        date("ram:EndDateTime", list(period)[0]?.["cbc:EndDate"]),
      ]),
    ...list(invoice["cac:AllowanceCharge"]).map(allowanceCharge),
    elIf("ram:SpecifiedTradePaymentTerms", [
      txt("ram:Description", list(invoice["cac:PaymentTerms"])[0]?.["cbc:Note"]),
      date("ram:DueDateDateTime", invoice["cbc:DueDate"]),
      txt("ram:DirectDebitMandateID", mandate?.["cbc:ID"]),
    ]),
    el("ram:SpecifiedTradeSettlementHeaderMonetarySummation", [
      txt("ram:LineTotalAmount", totals["cbc:LineExtensionAmount"]),
      txt("ram:AllowanceTotalAmount", totals["cbc:AllowanceTotalAmount"]),
      txt("ram:TaxBasisTotalAmount", totals["cbc:TaxExclusiveAmount"]),
      ...invoice["cac:TaxTotal"].map((total) => txt("ram:TaxTotalAmount", total["cbc:TaxAmount"], { currencyID: total["cbc:TaxAmount@currencyID"] })),
      txt("ram:GrandTotalAmount", totals["cbc:TaxInclusiveAmount"]),
      txt("ram:TotalPrepaidAmount", totals["cbc:PrepaidAmount"]),
      txt("ram:DuePayableAmount", totals["cbc:PayableAmount"]),
    ]),
    preceding &&
      el("ram:InvoiceReferencedDocument", [
        txt("ram:IssuerAssignedID", preceding["cbc:ID"]),
        date("ram:FormattedIssueDateTime", preceding["cbc:IssueDate"], "qdt"),
      ]),
    // BT-19
    elIf("ram:ReceivableSpecifiedTradeAccountingAccount", [txt("ram:ID", invoice["cbc:AccountingCost"])]),
  ]);
}

/** Serializes an invoice model as CII XML */
export function ciiXml(invoice: Invoice, profile: CiiProfile): string {
  assertPayeeHasName(invoice);
  return xmlDocument(
    el(
      "rsm:CrossIndustryInvoice",
      [
        el("rsm:ExchangedDocumentContext", [
          el("ram:BusinessProcessSpecifiedDocumentContextParameter", [txt("ram:ID", BUSINESS_PROCESS)]),
          el("ram:GuidelineSpecifiedDocumentContextParameter", [txt("ram:ID", GUIDELINE[profile])]),
        ]),
        el("rsm:ExchangedDocument", [
          txt("ram:ID", invoice["cbc:ID"]),
          txt("ram:TypeCode", invoice["cbc:InvoiceTypeCode"]),
          date("ram:IssueDateTime", invoice["cbc:IssueDate"]),
          ...list(invoice["cbc:Note"]).map((note) => el("ram:IncludedNote", [txt("ram:Content", note)])),
        ]),
        el("rsm:SupplyChainTradeTransaction", [...invoice["cac:InvoiceLine"].map(lineItem), agreement(invoice), delivery(invoice), settlement(invoice)]),
      ],
      ROOT_ATTRIBUTES,
    ),
  );
}
