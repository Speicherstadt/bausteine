import { assertPayeeHasName, type DocumentReference, type Invoice, type InvoiceLine, orderLineId } from "./model.ts";
import { el, txt, type XmlElement, xmlDocument } from "./xml-tree.ts";

/*
 * UBL 2.1 (Invoice and CreditNote) for XRechnung UBL, from the invoice model in model.ts. Its keys are already UBL
 * element names with attributes as "Element@Attribute". Child order follows the schema (UBL-Invoice-2.1.xsd,
 * UBL-CreditNote-2.1.xsd, UBL-CommonAggregateComponents-2.1.xsd) for the elements written by Haben; a key without a
 * slot in ORDER throws an error.
 */

const CUSTOMIZATION_ID = "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0";
const PROFILE_ID = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0";

const PARTY = ["cbc:EndpointID", "cac:PartyIdentification", "cac:PostalAddress", "cac:PartyTaxScheme", "cac:PartyLegalEntity", "cac:Contact"];
const ADDRESS = ["cbc:StreetName", "cbc:AdditionalStreetName", "cbc:CityName", "cbc:PostalZone", "cac:Country"];
const ALLOWANCE = [
  "cbc:ChargeIndicator",
  "cbc:AllowanceChargeReasonCode",
  "cbc:AllowanceChargeReason",
  "cbc:MultiplierFactorNumeric",
  "cbc:Amount",
  "cbc:BaseAmount",
  "cac:TaxCategory",
];
const TAX_CATEGORY = ["cbc:ID", "cbc:Percent", "cbc:TaxExemptionReasonCode", "cbc:TaxExemptionReason", "cac:TaxScheme"];

/** References whose order differs between invoice and credit note, after cac:ReceiptDocumentReference */
const INVOICE_REFERENCES = ["cac:OriginatorDocumentReference", "cac:ContractDocumentReference", "cac:AdditionalDocumentReference", "cac:ProjectReference"];
/** UBL-CreditNote-2.1.xsd: tender after the additional documents, no project (creditNoteProject) */
const CREDIT_NOTE_REFERENCES = ["cac:ContractDocumentReference", "cac:AdditionalDocumentReference", "cac:OriginatorDocumentReference"];

/** Invoice; credit notes use the same slots with CreditNote instead of Invoice, apart from the references */
const documentOrder = (references: string[]) => [
  "cbc:CustomizationID",
  "cbc:ProfileID",
  "cbc:ID",
  "cbc:IssueDate",
  "cbc:DueDate",
  "cbc:InvoiceTypeCode",
  "cbc:Note",
  "cbc:DocumentCurrencyCode",
  "cbc:TaxCurrencyCode",
  "cbc:AccountingCost",
  "cbc:BuyerReference",
  "cac:InvoicePeriod",
  "cac:OrderReference",
  "cac:BillingReference",
  "cac:DespatchDocumentReference",
  "cac:ReceiptDocumentReference",
  ...references,
  "cac:AccountingSupplierParty",
  "cac:AccountingCustomerParty",
  "cac:PayeeParty",
  "cac:Delivery",
  "cac:PaymentMeans",
  "cac:PaymentTerms",
  "cac:AllowanceCharge",
  "cac:TaxTotal",
  "cac:LegalMonetaryTotal",
  "cac:InvoiceLine",
];

const ORDER: Record<string, string[]> = {
  "cac:InvoicePeriod": ["cbc:StartDate", "cbc:EndDate"],
  "cac:OrderReference": ["cbc:ID", "cbc:SalesOrderID"],
  "cac:BillingReference": ["cac:InvoiceDocumentReference"],
  "cac:InvoiceDocumentReference": ["cbc:ID", "cbc:IssueDate"],
  "cac:DespatchDocumentReference": ["cbc:ID"],
  "cac:ReceiptDocumentReference": ["cbc:ID"],
  "cac:OriginatorDocumentReference": ["cbc:ID"],
  "cac:ContractDocumentReference": ["cbc:ID"],
  "cac:AdditionalDocumentReference": ["cbc:ID", "cbc:DocumentTypeCode", "cbc:DocumentDescription", "cac:Attachment"],
  "cac:ProjectReference": ["cbc:ID"],
  "cac:Attachment": ["cbc:EmbeddedDocumentBinaryObject"],
  "cac:AccountingSupplierParty": ["cac:Party"],
  "cac:AccountingCustomerParty": ["cac:Party"],
  "cac:PayeeParty": ["cac:PartyName"],
  "cac:Party": PARTY,
  "cac:PartyIdentification": ["cbc:ID"],
  "cac:PostalAddress": ADDRESS,
  "cac:Address": ADDRESS,
  "cac:Country": ["cbc:IdentificationCode"],
  "cac:PartyTaxScheme": ["cbc:CompanyID", "cac:TaxScheme"],
  "cac:TaxScheme": ["cbc:ID"],
  "cac:PartyLegalEntity": ["cbc:RegistrationName", "cbc:CompanyID", "cbc:CompanyLegalForm"],
  "cac:Contact": ["cbc:Name", "cbc:Telephone", "cbc:ElectronicMail"],
  "cac:Delivery": ["cbc:ActualDeliveryDate", "cac:DeliveryLocation", "cac:DeliveryParty"],
  "cac:DeliveryLocation": ["cac:Address"],
  "cac:DeliveryParty": ["cac:PartyName"],
  "cac:PartyName": ["cbc:Name"],
  "cac:PaymentMeans": ["cbc:PaymentMeansCode", "cbc:PaymentID", "cac:PayeeFinancialAccount", "cac:PaymentMandate"],
  "cac:PayeeFinancialAccount": ["cbc:ID", "cbc:Name", "cac:FinancialInstitutionBranch"],
  "cac:FinancialInstitutionBranch": ["cbc:ID"],
  "cac:PaymentMandate": ["cbc:ID", "cac:PayerFinancialAccount"],
  "cac:PayerFinancialAccount": ["cbc:ID"],
  "cac:PaymentTerms": ["cbc:Note"],
  "cac:AllowanceCharge": ALLOWANCE,
  "cac:TaxCategory": TAX_CATEGORY,
  "cac:ClassifiedTaxCategory": TAX_CATEGORY,
  "cac:TaxTotal": ["cbc:TaxAmount", "cac:TaxSubtotal"],
  "cac:TaxSubtotal": ["cbc:TaxableAmount", "cbc:TaxAmount", "cac:TaxCategory"],
  "cac:LegalMonetaryTotal": [
    "cbc:LineExtensionAmount",
    "cbc:TaxExclusiveAmount",
    "cbc:TaxInclusiveAmount",
    "cbc:AllowanceTotalAmount",
    "cbc:PrepaidAmount",
    "cbc:PayableAmount",
  ],
  "cac:InvoiceLine": ["cbc:ID", "cbc:InvoicedQuantity", "cbc:LineExtensionAmount", "cac:OrderLineReference", "cac:AllowanceCharge", "cac:Item", "cac:Price"],
  "cac:OrderLineReference": ["cbc:LineID"],
  "cac:Item": ["cbc:Description", "cbc:Name", "cac:SellersItemIdentification", "cac:ClassifiedTaxCategory"],
  "cac:SellersItemIdentification": ["cbc:ID"],
  "cac:Price": ["cbc:PriceAmount"],
};

type Value = string | Value[] | { [key: string]: Value };

/** Builds element(s) from a model value; arrays emit multiple elements of the same name */
function elements(name: string, value: Value, attributes: Record<string, string>, rename: (name: string) => string): XmlElement[] {
  if (Array.isArray(value)) return value.flatMap((item) => elements(name, item, attributes, rename));
  if (typeof value === "string") return [txt(rename(name), value, attributes)].filter((e): e is XmlElement => e !== null);
  return [el(rename(name), children(name, value, ORDER[name], rename), attributes)];
}

/** Child elements in schema order; a key set to undefined counts as omitted, an empty attribute too (schemeID="" breaks BR-CL-07) */
function children(parent: string, value: { [key: string]: Value | undefined }, order: string[] | undefined, rename: (name: string) => string): XmlElement[] {
  const keys = Object.keys(value).filter((key) => !key.includes("@"));
  for (const key of keys) {
    if (!order?.includes(key)) throw new Error(`UBL: ${key} in ${parent} has no slot in element order`);
  }
  return order!
    .filter((key) => value[key] !== undefined)
    .flatMap((key) => {
      const attributes = Object.fromEntries(
        Object.entries(value)
          .filter(([k, v]) => k.startsWith(`${key}@`) && v)
          .map(([k, v]) => [k.slice(key.length + 1), v as string]),
      );
      return elements(key, value[key]!, attributes, rename);
    });
}

/** Credit note (381): root CreditNote, InvoiceLine → CreditNoteLine, InvoicedQuantity → CreditedQuantity, no DueDate */
function creditNoteName(name: string): string {
  if (name === "cbc:InvoicedQuantity") return "cbc:CreditedQuantity";
  if (name === "cbc:InvoiceTypeCode") return "cbc:CreditNoteTypeCode";
  if (name === "cac:InvoiceLine") return "cac:CreditNoteLine";
  return name;
}

/**
 * Project (BT-11) of a credit note: UBL-CreditNote-2.1.xsd has no cac:ProjectReference, EN 16931-3-2 puts it into
 * cac:AdditionalDocumentReference with type code 50 (allowed there by UBL-SR-43)
 */
function creditNoteProject(invoice: { [key: string]: Value }) {
  const project = invoice["cac:ProjectReference"] as DocumentReference | undefined;
  delete invoice["cac:ProjectReference"];
  if (!project) return;
  const others = (invoice["cac:AdditionalDocumentReference"] ?? []) as Value[];
  invoice["cac:AdditionalDocumentReference"] = [{ ...project, "cbc:DocumentTypeCode": "50" }, ...others];
}

/** Line with a trimmed purchase order line (BT-132), without the reference if it is blank */
function withOrderLine(line: InvoiceLine): InvoiceLine {
  const id = orderLineId(line);
  return { ...line, "cac:OrderLineReference": id ? { "cbc:LineID": id } : undefined };
}

/** Serializes an invoice or credit note as UBL 2.1 XML */
export function ublXml(data: Invoice): string {
  assertPayeeHasName(data);
  const lines = data["cac:InvoiceLine"].map(withOrderLine);
  const invoice = { "cbc:CustomizationID": CUSTOMIZATION_ID, "cbc:ProfileID": PROFILE_ID, ...data, "cac:InvoiceLine": lines } as unknown as {
    [key: string]: Value;
  };
  const credit = invoice["cbc:InvoiceTypeCode"] === "381";
  if (credit) {
    delete invoice["cbc:DueDate"];
    creditNoteProject(invoice);
  }
  const root = credit ? "CreditNote" : "Invoice";
  return xmlDocument(
    el(root, children(root, invoice, documentOrder(credit ? CREDIT_NOTE_REFERENCES : INVOICE_REFERENCES), credit ? creditNoteName : (name) => name), {
      xmlns: `urn:oasis:names:specification:ubl:schema:xsd:${root}-2`,
      "xmlns:cac": "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2",
      "xmlns:cbc": "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2",
    }),
  );
}
