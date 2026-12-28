import { allowanceCharge, childValue, type DocumentElement, group, type Rule, type Rules } from "./read-document-rules.ts";

/*
 * UBL 2.1 Invoice and CreditNote: element paths to business terms of EN 16931-1, binding EN 16931-3-2 as implemented in
 * ubl-invoice-xr.xsl and ubl-creditnote-xr.xsl of itplr-kosit/xrechnung-visualization @ a144a93.
 */

function address(term: string, [street, additional, line, city, zone, region, country]: string[]): Rule {
  return group(term, {
    StreetName: street as string,
    AdditionalStreetName: additional as string,
    AddressLine: group(undefined, { Line: line as string }),
    CityName: city as string,
    PostalZone: zone as string,
    CountrySubentity: region as string,
    Country: group(undefined, { IdentificationCode: country as string }),
  });
}

const contact = (term: string, [name, phone, mail]: [string, string, string]): Rule => group(term, { Name: name, Telephone: phone, ElectronicMail: mail });

/** CompanyID by the tax scheme beside it: VAT ID (BR-CO-09: in any case), or for the seller the tax number (any other scheme) */
function taxScheme(vat: string, other?: string): Rule {
  return (element) => {
    const scheme = childValue(element, "TaxScheme", "ID")?.toUpperCase();
    const term = scheme === "VAT" ? vat : scheme && other;
    return term ? group(undefined, { CompanyID: term }) : undefined;
  };
}

/** PartyIdentification: an ID with schemeID SEPA is the creditor identifier (BT-90) */
const identification = (term: string, creditor?: string): Rule =>
  group(undefined, { ID: (id) => (creditor && id.attributes.schemeID?.toUpperCase() === "SEPA" ? creditor : term) });

const seller = group("BG-4", {
  Party: group(undefined, {
    EndpointID: "BT-34",
    PartyIdentification: identification("BT-29", "BT-90"),
    PartyName: group(undefined, { Name: "BT-28" }),
    PostalAddress: address("BG-5", ["BT-35", "BT-36", "BT-162", "BT-37", "BT-38", "BT-39", "BT-40"]),
    PartyTaxScheme: taxScheme("BT-31", "BT-32"),
    PartyLegalEntity: group(undefined, { RegistrationName: "BT-27", CompanyID: "BT-30", CompanyLegalForm: "BT-33" }),
    Contact: contact("BG-6", ["BT-41", "BT-42", "BT-43"]),
  }),
});

const buyer = group("BG-7", {
  Party: group(undefined, {
    EndpointID: "BT-49",
    PartyIdentification: identification("BT-46"),
    PartyName: group(undefined, { Name: "BT-45" }),
    PostalAddress: address("BG-8", ["BT-50", "BT-51", "BT-163", "BT-52", "BT-53", "BT-54", "BT-55"]),
    PartyTaxScheme: taxScheme("BT-48"),
    PartyLegalEntity: group(undefined, { RegistrationName: "BT-44", CompanyID: "BT-47" }),
    Contact: contact("BG-9", ["BT-56", "BT-57", "BT-58"]),
  }),
});

const delivery = group("BG-13", {
  ActualDeliveryDate: "BT-72",
  DeliveryLocation: group(undefined, {
    ID: "BT-71",
    Address: address("BG-15", ["BT-75", "BT-76", "BT-165", "BT-77", "BT-78", "BT-79", "BT-80"]),
  }),
  DeliveryParty: group(undefined, { PartyName: group(undefined, { Name: "BT-70" }) }),
});

const paymentMeans = group("BG-16", {
  PaymentMeansCode: { term: "BT-81", attributeTerms: { name: "BT-82" } },
  PaymentDueDate: "BT-9",
  PaymentID: "BT-83",
  CardAccount: group("BG-18", { PrimaryAccountNumberID: "BT-87", HolderName: "BT-88" }),
  PayeeFinancialAccount: group("BG-17", { ID: "BT-84", Name: "BT-85", FinancialInstitutionBranch: group(undefined, { ID: "BT-86" }) }),
  PaymentMandate: group("BG-19", { ID: "BT-89", PayerFinancialAccount: group(undefined, { ID: "BT-91" }) }),
});

/** Amount, BaseAmount, percent, reason, reason code, then category and rate at document level */
function adjustment(term: string, [amount, base, percent, reason, code, category, rate]: string[]): [string, Rules] {
  const rules: Rules = {
    Amount: amount as string,
    BaseAmount: base as string,
    MultiplierFactorNumeric: percent as string,
    AllowanceChargeReason: reason as string,
    AllowanceChargeReasonCode: code as string,
  };
  if (category && rate) rules.TaxCategory = group(undefined, { ID: category, Percent: rate });
  return [term, rules];
}

/**
 * BT-111 is the TaxTotal in the accounting currency (BT-6), the other one holds BT-110 and the breakdown (BG-23). BT-116
 * and BT-117 are amounts in the invoice currency, so a breakdown beside BT-111 gets no terms (ubl-invoice-xr.xsl takes all)
 */
function taxTotal(documentCurrency: string | undefined, taxCurrency: string | undefined): Rule {
  return (total) => {
    const amount = total.children.find((child) => child.name === "TaxAmount");
    if (taxCurrency && taxCurrency !== documentCurrency && amount?.attributes.currencyID === taxCurrency) {
      return group(undefined, { TaxAmount: "BT-111" });
    }
    return group(undefined, {
      TaxAmount: "BT-110",
      TaxSubtotal: group("BG-23", {
        TaxableAmount: "BT-116",
        TaxAmount: "BT-117",
        TaxCategory: group(undefined, { ID: "BT-118", Percent: "BT-119", TaxExemptionReasonCode: "BT-121", TaxExemptionReason: "BT-120" }),
      }),
    });
  };
}

const monetaryTotal = group("BG-22", {
  LineExtensionAmount: "BT-106",
  TaxExclusiveAmount: "BT-109",
  TaxInclusiveAmount: "BT-112",
  AllowanceTotalAmount: "BT-107",
  ChargeTotalAmount: "BT-108",
  PrepaidAmount: "BT-113",
  PayableRoundingAmount: "BT-114",
  PayableAmount: "BT-115",
});

/**
 * DocumentTypeCode 130 is the invoiced object (BT-18), in a credit note 50 the project (BT-11), anything else a
 * supporting document (BG-24). An object or project with an attachment is a BG-24 too, so that nothing gets lost.
 */
function documentReference(creditNote: boolean): Rule {
  return (reference) => {
    const type = childValue(reference, "DocumentTypeCode");
    const id = type === "130" ? "BT-18" : type === "50" && creditNote ? "BT-11" : "BT-122";
    if (id !== "BT-122" && !reference.children.some((child) => child.name === "Attachment")) return group(undefined, { ID: id });
    return group("BG-24", {
      ID: id,
      DocumentDescription: "BT-123",
      Attachment: group(undefined, {
        EmbeddedDocumentBinaryObject: "BT-125",
        ExternalReference: group(undefined, { URI: "BT-124" }),
      }),
    });
  };
}

/** The groups below a line, and below a sub line of the XRechnung extension */
const LINE_GROUPS = {
  "BG-25": {
    allowance: "BG-27",
    charge: "BG-28",
    period: "BG-26",
    item: "BG-31",
    tax: "BG-30",
    property: "BG-32",
    price: "BG-29",
  },
  "BG-DEX-01": {
    allowance: "BG-DEX-03",
    charge: "BG-DEX-04",
    period: "BG-DEX-05",
    item: "BG-DEX-02",
    tax: "BG-DEX-06",
    property: "BG-DEX-08",
    price: "BG-DEX-07",
  },
};

/** InvoiceLine or CreditNoteLine; sub lines of the XRechnung extension have the same content */
function line(term: keyof typeof LINE_GROUPS): Rule {
  return (): Rule => {
    const groups = LINE_GROUPS[term];
    const quantity = { term: "BT-129", attributeTerms: { unitCode: "BT-130" } };
    return group(term, {
      ID: "BT-126",
      Note: "BT-127",
      InvoicedQuantity: quantity,
      CreditedQuantity: quantity,
      LineExtensionAmount: "BT-131",
      AccountingCost: "BT-133",
      InvoicePeriod: group(groups.period, { StartDate: "BT-134", EndDate: "BT-135" }),
      OrderLineReference: group(undefined, { LineID: "BT-132" }),
      DocumentReference: (reference) => (childValue(reference, "DocumentTypeCode") === "130" ? group(undefined, { ID: "BT-128" }) : undefined),
      AllowanceCharge: allowanceCharge(
        ["ChargeIndicator"],
        adjustment(groups.allowance, ["BT-136", "BT-137", "BT-138", "BT-139", "BT-140"]),
        adjustment(groups.charge, ["BT-141", "BT-142", "BT-143", "BT-144", "BT-145"]),
      ),
      Item: group(groups.item, {
        Description: "BT-154",
        Name: "BT-153",
        BuyersItemIdentification: group(undefined, { ID: "BT-156" }),
        SellersItemIdentification: group(undefined, { ID: "BT-155" }),
        StandardItemIdentification: group(undefined, { ID: "BT-157" }),
        OriginCountry: group(undefined, { IdentificationCode: "BT-159" }),
        CommodityClassification: group(undefined, { ItemClassificationCode: "BT-158" }),
        ClassifiedTaxCategory: group(groups.tax, { ID: "BT-151", Percent: "BT-152" }),
        AdditionalItemProperty: group(groups.property, { Name: "BT-160", Value: "BT-161" }),
      }),
      Price: group(groups.price, {
        PriceAmount: "BT-146",
        BaseQuantity: { term: "BT-149", attributeTerms: { unitCode: "BT-150" } },
        AllowanceCharge: group(undefined, { Amount: "BT-147", BaseAmount: "BT-148" }),
      }),
      SubInvoiceLine: line("BG-DEX-01"),
      SubCreditNoteLine: line("BG-DEX-01"),
    });
  };
}

export function ublRules(root: DocumentElement): Rule {
  const creditNote = root.name === "CreditNote";
  return group(undefined, {
    CustomizationID: "BT-24",
    ProfileID: "BT-23",
    ID: "BT-1",
    IssueDate: "BT-2",
    DueDate: "BT-9",
    InvoiceTypeCode: "BT-3",
    CreditNoteTypeCode: "BT-3",
    // "#code#text" notes hold the subject code (BT-21) in the value of BT-22
    Note: "BT-22",
    TaxPointDate: "BT-7",
    DocumentCurrencyCode: "BT-5",
    TaxCurrencyCode: "BT-6",
    AccountingCost: "BT-19",
    BuyerReference: "BT-10",
    InvoicePeriod: group("BG-14", { StartDate: "BT-73", EndDate: "BT-74", DescriptionCode: "BT-8" }),
    OrderReference: group(undefined, { ID: "BT-13", SalesOrderID: "BT-14" }),
    BillingReference: group(undefined, { InvoiceDocumentReference: group("BG-3", { ID: "BT-25", IssueDate: "BT-26" }) }),
    DespatchDocumentReference: group(undefined, { ID: "BT-16" }),
    ReceiptDocumentReference: group(undefined, { ID: "BT-15" }),
    OriginatorDocumentReference: group(undefined, { ID: "BT-17" }),
    ContractDocumentReference: group(undefined, { ID: "BT-12" }),
    AdditionalDocumentReference: documentReference(creditNote),
    ProjectReference: group(undefined, { ID: "BT-11" }),
    AccountingSupplierParty: seller,
    AccountingCustomerParty: buyer,
    PayeeParty: group("BG-10", {
      PartyIdentification: identification("BT-60", "BT-90"),
      PartyName: group(undefined, { Name: "BT-59" }),
      PartyLegalEntity: group(undefined, { CompanyID: "BT-61" }),
    }),
    TaxRepresentativeParty: group("BG-11", {
      PartyName: group(undefined, { Name: "BT-62" }),
      PostalAddress: address("BG-12", ["BT-64", "BT-65", "BT-164", "BT-66", "BT-67", "BT-68", "BT-69"]),
      PartyTaxScheme: taxScheme("BT-63"),
    }),
    Delivery: delivery,
    PaymentMeans: paymentMeans,
    PaymentTerms: group(undefined, { Note: "BT-20" }),
    AllowanceCharge: allowanceCharge(
      ["ChargeIndicator"],
      adjustment("BG-20", ["BT-92", "BT-93", "BT-94", "BT-97", "BT-98", "BT-95", "BT-96"]),
      adjustment("BG-21", ["BT-99", "BT-100", "BT-101", "BT-104", "BT-105", "BT-102", "BT-103"]),
    ),
    TaxTotal: taxTotal(childValue(root, "DocumentCurrencyCode"), childValue(root, "TaxCurrencyCode")),
    LegalMonetaryTotal: monetaryTotal,
    InvoiceLine: line("BG-25"),
    CreditNoteLine: line("BG-25"),
  });
}
