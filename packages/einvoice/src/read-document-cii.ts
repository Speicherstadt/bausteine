import { allowanceCharge, childValue, type DocumentElement, group, type Rule, type Rules } from "./read-document-rules.ts";

/*
 * CII (UN/CEFACT CrossIndustryInvoice D16B): element paths to business terms of EN 16931-1, binding EN 16931-3-3 as
 * implemented in cii-xr.xsl of itplr-kosit/xrechnung-visualization @ a144a93. ZUGFeRD 1.0 (CrossIndustryDocument)
 * predates EN 16931 and gets no terms.
 */

/** A group of CountryID, address lines and so on; the numbers run in this order */
function address(term: string, [line1, line2, line3, city, postcode, region, country]: string[]): Rule {
  const names = ["LineOne", "LineTwo", "LineThree", "CityName", "PostcodeCode", "CountrySubDivisionName", "CountryID"];
  const terms = [line1, line2, line3, city, postcode, region, country];
  return group(term, Object.fromEntries(names.map((name, i) => [name, terms[i] as string])));
}

function contact(term: string, [name, phone, mail]: [string, string, string]): Rule {
  return group(term, {
    PersonName: name,
    DepartmentName: name,
    TelephoneUniversalCommunication: group(undefined, { CompleteNumber: phone }),
    EmailURIUniversalCommunication: group(undefined, { URIID: mail }),
  });
}

/** ID of a tax registration by its schemeID */
const registration = (terms: Record<string, string>): Rule =>
  group(undefined, { ID: (id) => (Object.hasOwn(terms, id.attributes.schemeID ?? "") ? terms[id.attributes.schemeID ?? ""] : undefined) });

const legalOrganization = (id: string, tradingName?: string): Rule =>
  group(undefined, { ID: id, ...(tradingName ? { TradingBusinessName: tradingName } : {}) });

const seller = group("BG-4", {
  ID: "BT-29",
  GlobalID: "BT-29",
  Name: "BT-27",
  Description: "BT-33",
  SpecifiedLegalOrganization: legalOrganization("BT-30", "BT-28"),
  DefinedTradeContact: contact("BG-6", ["BT-41", "BT-42", "BT-43"]),
  PostalTradeAddress: address("BG-5", ["BT-35", "BT-36", "BT-162", "BT-37", "BT-38", "BT-39", "BT-40"]),
  URIUniversalCommunication: group(undefined, { URIID: "BT-34" }),
  SpecifiedTaxRegistration: registration({ VA: "BT-31", FC: "BT-32" }),
});

/** BT-46, BT-60 and BT-71: the GlobalID with a schemeID if there is one, else the ID */
function identified(group: string | undefined, term: string, children: Rules): Rule {
  return (party) => {
    const global = party.children.some((child) => child.name === "GlobalID" && child.attributes.schemeID !== undefined);
    return { term: group, children: { ...children, ...(global ? { GlobalID: term } : { ID: term }) } };
  };
}

const buyer = identified("BG-7", "BT-46", {
  Name: "BT-44",
  SpecifiedLegalOrganization: legalOrganization("BT-47", "BT-45"),
  DefinedTradeContact: contact("BG-9", ["BT-56", "BT-57", "BT-58"]),
  PostalTradeAddress: address("BG-8", ["BT-50", "BT-51", "BT-163", "BT-52", "BT-53", "BT-54", "BT-55"]),
  URIUniversalCommunication: group(undefined, { URIID: "BT-49" }),
  SpecifiedTaxRegistration: registration({ VA: "BT-48", VAT: "BT-48" }),
});

const taxRepresentative = group("BG-11", {
  Name: "BT-62",
  // BR-56 asks for schemeID VA; cii-xr.xsl takes any ID
  SpecifiedTaxRegistration: registration({ VA: "BT-63" }),
  PostalTradeAddress: address("BG-12", ["BT-64", "BT-65", "BT-164", "BT-66", "BT-67", "BT-68", "BT-69"]),
});

const issuerId = (term: string): Rule => group(undefined, { IssuerAssignedID: term });

/**
 * TypeCode 50 is the tender (BT-17), 130 the invoiced object (BT-18), anything else a supporting document (BG-24), whose
 * reference BR-52 asks for. A tender or object with an attachment or address is a BG-24 too, so that nothing gets lost.
 */
function headerReference(reference: DocumentElement): Rule {
  const type = childValue(reference, "TypeCode");
  const id = type === "50" ? "BT-17" : type === "130" ? "BT-18" : "BT-122";
  const attached = reference.children.some((child) => child.name === "AttachmentBinaryObject" || child.name === "URIID");
  if (id !== "BT-122" && !attached) return issuerId(id);
  return group("BG-24", { IssuerAssignedID: id, Name: "BT-123", URIID: "BT-124", AttachmentBinaryObject: "BT-125" });
}

const agreement = group(undefined, {
  BuyerReference: "BT-10",
  SellerTradeParty: seller,
  BuyerTradeParty: buyer,
  SellerTaxRepresentativeTradeParty: taxRepresentative,
  SellerOrderReferencedDocument: issuerId("BT-14"),
  BuyerOrderReferencedDocument: issuerId("BT-13"),
  ContractReferencedDocument: issuerId("BT-12"),
  SpecifiedProcuringProject: group(undefined, { ID: "BT-11" }),
  AdditionalReferencedDocument: headerReference,
});

const dateTime = (term: string): Rule => group(undefined, { DateTimeString: term });

const delivery = group("BG-13", {
  ShipToTradeParty: identified(undefined, "BT-71", {
    Name: "BT-70",
    PostalTradeAddress: address("BG-15", ["BT-75", "BT-76", "BT-165", "BT-77", "BT-78", "BT-79", "BT-80"]),
  }),
  ActualDeliverySupplyChainEvent: group(undefined, { OccurrenceDateTime: dateTime("BT-72") }),
  DespatchAdviceReferencedDocument: issuerId("BT-16"),
  ReceivingAdviceReferencedDocument: issuerId("BT-15"),
});

const period = (term: string, start: string, end: string): Rule => group(term, { StartDateTime: dateTime(start), EndDateTime: dateTime(end) });

const paymentMeans = group("BG-16", {
  TypeCode: "BT-81",
  Information: "BT-82",
  ApplicableTradeSettlementFinancialCard: group("BG-18", { ID: "BT-87", CardholderName: "BT-88" }),
  PayerPartyDebtorFinancialAccount: group(undefined, { IBANID: "BT-91" }),
  PayeePartyCreditorFinancialAccount: group("BG-17", { IBANID: "BT-84", ProprietaryID: "BT-84", AccountName: "BT-85" }),
  PayeeSpecifiedCreditorFinancialInstitution: group(undefined, { BICID: "BT-86" }),
});

/** ActualAmount, BasisAmount, CalculationPercent, Reason, ReasonCode, then category and rate at document level */
function adjustment(term: string, [amount, base, percent, reason, code, category, rate]: string[]): [string, Rules] {
  const rules: Rules = {
    ActualAmount: amount as string,
    BasisAmount: base as string,
    CalculationPercent: percent as string,
    Reason: reason as string,
    ReasonCode: code as string,
  };
  if (category && rate) rules.CategoryTradeTax = group(undefined, { CategoryCode: category, RateApplicablePercent: rate });
  return [term, rules];
}

const summation = (invoiceCurrency: string | undefined, taxCurrency: string | undefined): Rule =>
  group("BG-22", {
    LineTotalAmount: "BT-106",
    AllowanceTotalAmount: "BT-107",
    ChargeTotalAmount: "BT-108",
    TaxBasisTotalAmount: "BT-109",
    // BT-111 is the tax total in the accounting currency (BT-6), BT-110 the one in the invoice currency
    TaxTotalAmount: ({ attributes }) => (taxCurrency !== invoiceCurrency && attributes.currencyID === taxCurrency && taxCurrency ? "BT-111" : "BT-110"),
    RoundingAmount: "BT-114",
    GrandTotalAmount: "BT-112",
    TotalPrepaidAmount: "BT-113",
    DuePayableAmount: "BT-115",
  });

function settlement(element: DocumentElement): Rule {
  return group(undefined, {
    CreditorReferenceID: "BT-90",
    PaymentReference: "BT-83",
    TaxCurrencyCode: "BT-6",
    InvoiceCurrencyCode: "BT-5",
    PayeeTradeParty: identified("BG-10", "BT-60", { Name: "BT-59", SpecifiedLegalOrganization: legalOrganization("BT-61") }),
    SpecifiedTradeSettlementPaymentMeans: paymentMeans,
    ApplicableTradeTax: group("BG-23", {
      CalculatedAmount: "BT-117",
      ExemptionReason: "BT-120",
      BasisAmount: "BT-116",
      CategoryCode: "BT-118",
      ExemptionReasonCode: "BT-121",
      TaxPointDate: group(undefined, { DateString: "BT-7" }),
      DueDateTypeCode: "BT-8",
      RateApplicablePercent: "BT-119",
    }),
    BillingSpecifiedPeriod: period("BG-14", "BT-73", "BT-74"),
    SpecifiedTradeAllowanceCharge: allowanceCharge(
      ["ChargeIndicator", "Indicator"],
      adjustment("BG-20", ["BT-92", "BT-93", "BT-94", "BT-97", "BT-98", "BT-95", "BT-96"]),
      adjustment("BG-21", ["BT-99", "BT-100", "BT-101", "BT-104", "BT-105", "BT-102", "BT-103"]),
    ),
    SpecifiedTradePaymentTerms: group(undefined, { Description: "BT-20", DueDateDateTime: dateTime("BT-9"), DirectDebitMandateID: "BT-89" }),
    SpecifiedTradeSettlementHeaderMonetarySummation: summation(childValue(element, "InvoiceCurrencyCode"), childValue(element, "TaxCurrencyCode")),
    InvoiceReferencedDocument: group("BG-3", { IssuerAssignedID: "BT-25", FormattedIssueDateTime: dateTime("BT-26") }),
    ReceivableSpecifiedTradeAccountingAccount: group(undefined, { ID: "BT-19" }),
  });
}

const lineItem = group("BG-25", {
  AssociatedDocumentLineDocument: group(undefined, { LineID: "BT-126", IncludedNote: group(undefined, { Content: "BT-127" }) }),
  SpecifiedTradeProduct: group("BG-31", {
    GlobalID: "BT-157",
    SellerAssignedID: "BT-155",
    BuyerAssignedID: "BT-156",
    Name: "BT-153",
    Description: "BT-154",
    ApplicableProductCharacteristic: group("BG-32", { Description: "BT-160", Value: "BT-161" }),
    DesignatedProductClassification: group(undefined, { ClassCode: "BT-158" }),
    OriginTradeCountry: group(undefined, { ID: "BT-159" }),
  }),
  SpecifiedLineTradeAgreement: group("BG-29", {
    BuyerOrderReferencedDocument: group(undefined, { LineID: "BT-132" }),
    GrossPriceProductTradePrice: group(undefined, {
      ChargeAmount: "BT-148",
      BasisQuantity: { term: "BT-149", attributeTerms: { unitCode: "BT-150" } },
      AppliedTradeAllowanceCharge: group(undefined, { ActualAmount: "BT-147" }),
    }),
    NetPriceProductTradePrice: group(undefined, {
      ChargeAmount: "BT-146",
      BasisQuantity: { term: "BT-149", attributeTerms: { unitCode: "BT-150" } },
    }),
  }),
  SpecifiedLineTradeDelivery: group(undefined, { BilledQuantity: { term: "BT-129", attributeTerms: { unitCode: "BT-130" } } }),
  SpecifiedLineTradeSettlement: group(undefined, {
    ApplicableTradeTax: group("BG-30", { CategoryCode: "BT-151", RateApplicablePercent: "BT-152" }),
    BillingSpecifiedPeriod: period("BG-26", "BT-134", "BT-135"),
    SpecifiedTradeAllowanceCharge: allowanceCharge(
      ["ChargeIndicator", "Indicator"],
      adjustment("BG-27", ["BT-136", "BT-137", "BT-138", "BT-139", "BT-140"]),
      adjustment("BG-28", ["BT-141", "BT-142", "BT-143", "BT-144", "BT-145"]),
    ),
    SpecifiedTradeSettlementLineMonetarySummation: group(undefined, { LineTotalAmount: "BT-131" }),
    AdditionalReferencedDocument: (reference) => (childValue(reference, "TypeCode") === "130" ? issuerId("BT-128") : undefined),
    ReceivableSpecifiedTradeAccountingAccount: group(undefined, { ID: "BT-133" }),
  }),
});

export const CII_RULES: Rule = group(undefined, {
  ExchangedDocumentContext: group("BG-2", {
    BusinessProcessSpecifiedDocumentContextParameter: group(undefined, { ID: "BT-23" }),
    GuidelineSpecifiedDocumentContextParameter: group(undefined, { ID: "BT-24" }),
  }),
  ExchangedDocument: group(undefined, {
    ID: "BT-1",
    TypeCode: "BT-3",
    IssueDateTime: dateTime("BT-2"),
    IncludedNote: group("BG-1", { Content: "BT-22", SubjectCode: "BT-21" }),
  }),
  SupplyChainTradeTransaction: group(undefined, {
    IncludedSupplyChainTradeLineItem: lineItem,
    ApplicableHeaderTradeAgreement: agreement,
    ApplicableHeaderTradeDelivery: delivery,
    ApplicableHeaderTradeSettlement: settlement,
  }),
});
