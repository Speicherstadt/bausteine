/*
 * EN 16931 invoice model written by cii.ts and ubl.ts (built by toEInvoiceData in Haben's @haben/dokumente):
 * only the fields populated by Haben. Keys use UBL element names (EN 16931-3-2), attributes use "Element@Attribute",
 * allowing ubl.ts to serialize without a mapping table. Amounts are pre-formatted decimal strings ("1234.56").
 */

export interface Address {
  "cbc:StreetName": string;
  /** Second address line (BT-36, BT-51, BT-76), only if an additional street line exists */
  "cbc:AdditionalStreetName"?: string;
  "cbc:CityName": string;
  "cbc:PostalZone": string;
  "cac:Country": { "cbc:IdentificationCode": string };
}

export interface TaxScheme {
  "cbc:ID": string;
}

export interface TaxCategory {
  /** Tax category per UNTDID 5305 (BT-151, BT-118, BT-95) */
  "cbc:ID": string;
  "cbc:Percent"?: string;
  "cbc:TaxExemptionReasonCode"?: string;
  "cbc:TaxExemptionReason"?: string;
  "cac:TaxScheme": TaxScheme;
}

export interface PartyIdentification {
  "cbc:ID": string;
  /** SEPA: creditor identifier (BT-90), placed outside seller in CII */
  "cbc:ID@schemeID"?: "SEPA";
}

export interface Party {
  "cbc:EndpointID"?: string;
  "cbc:EndpointID@schemeID"?: string;
  "cac:PartyIdentification"?: PartyIdentification | PartyIdentification[];
  "cac:PostalAddress": Address;
  "cac:PartyTaxScheme"?: { "cbc:CompanyID": string; "cac:TaxScheme": TaxScheme } | { "cbc:CompanyID": string; "cac:TaxScheme": TaxScheme }[];
  "cac:PartyLegalEntity": { "cbc:RegistrationName": string; "cbc:CompanyID"?: string; "cbc:CompanyLegalForm"?: string };
  "cac:Contact"?: { "cbc:Name"?: string; "cbc:Telephone"?: string; "cbc:ElectronicMail"?: string };
}

export interface Allowance {
  "cbc:ChargeIndicator": "false";
  "cbc:AllowanceChargeReasonCode": string;
  "cbc:AllowanceChargeReason": string;
  "cbc:MultiplierFactorNumeric"?: string;
  "cbc:Amount": string;
  "cbc:Amount@currencyID": string;
  "cbc:BaseAmount"?: string;
  "cbc:BaseAmount@currencyID"?: string;
}

/** Document-level allowance (BG-20) with tax category */
export interface DocumentAllowance extends Allowance {
  "cac:TaxCategory": TaxCategory;
}

export interface InvoiceLine {
  "cbc:ID": string;
  "cbc:InvoicedQuantity": string;
  "cbc:InvoicedQuantity@unitCode": string;
  "cbc:LineExtensionAmount": string;
  "cbc:LineExtensionAmount@currencyID": string;
  /** BT-132 line of the purchase order (BT-13) that this line invoices */
  "cac:OrderLineReference"?: { "cbc:LineID": string };
  "cac:AllowanceCharge"?: Allowance[];
  "cac:Item": {
    "cbc:Description"?: string;
    "cbc:Name": string;
    "cac:SellersItemIdentification"?: { "cbc:ID": string };
    "cac:ClassifiedTaxCategory": TaxCategory;
  };
  "cac:Price": { "cbc:PriceAmount": string; "cbc:PriceAmount@currencyID": string };
}

export interface TaxSubtotal {
  "cbc:TaxableAmount": string;
  "cbc:TaxableAmount@currencyID": string;
  "cbc:TaxAmount": string;
  "cbc:TaxAmount@currencyID": string;
  "cac:TaxCategory": TaxCategory;
}

export interface TaxTotal {
  "cbc:TaxAmount": string;
  "cbc:TaxAmount@currencyID": string;
  "cac:TaxSubtotal"?: TaxSubtotal[];
}

export interface PaymentMeans {
  /** UNTDID 4461: 58 SEPA credit transfer, 59 SEPA direct debit, 1 instrument not defined */
  "cbc:PaymentMeansCode": string;
  "cbc:PaymentID"?: string;
  "cac:PayeeFinancialAccount"?: { "cbc:ID": string; "cbc:Name": string; "cac:FinancialInstitutionBranch"?: { "cbc:ID": string } };
  "cac:PaymentMandate"?: { "cbc:ID": string; "cac:PayerFinancialAccount": { "cbc:ID": string } };
}

export interface Delivery {
  "cbc:ActualDeliveryDate"?: string;
  /** BG-15 delivery address */
  "cac:DeliveryLocation"?: { "cac:Address": Address };
  /** BT-70 deliver-to party name */
  "cac:DeliveryParty"?: { "cac:PartyName": { "cbc:Name": string } };
}

/**
 * Additional supporting document (BG-24) with embedded file: identifier (BT-122), description (BT-123), Base64 file
 * (BT-125) with MIME code and filename. Allowed MIME codes per EN 16931-1, "Binary Object" (BR-CL-24):
 * application/pdf, image/png, image/jpeg, text/csv, xlsx, and ods; filenames must be unique per invoice in XRechnung (BR-DE-22).
 */
export interface AdditionalDocumentReference {
  "cbc:ID": string;
  "cbc:DocumentDescription"?: string;
  "cac:Attachment": {
    "cbc:EmbeddedDocumentBinaryObject": string;
    "cbc:EmbeddedDocumentBinaryObject@mimeCode": string;
    "cbc:EmbeddedDocumentBinaryObject@filename": string;
  };
}

/**
 * Invoiced object (BT-18), e.g. a meter number: type code 130, with the scheme (BT-18-1) as UNTDID 1153 code (BR-CL-07).
 * Shares cac:AdditionalDocumentReference with BG-24 in UBL; at most one per invoice.
 */
export interface InvoicedObjectReference {
  "cbc:ID": string;
  "cbc:ID@schemeID"?: string;
  "cbc:DocumentTypeCode": "130";
}

/** Reference to another document, by number only */
export interface DocumentReference {
  "cbc:ID": string;
}

export interface Invoice {
  "cbc:ID": string;
  "cbc:IssueDate": string;
  "cbc:DueDate"?: string;
  /** UNTDID 1001: 380 commercial invoice, 326 partial invoice, 381 credit note */
  "cbc:InvoiceTypeCode": string;
  "cbc:Note"?: string[];
  "cbc:DocumentCurrencyCode": string;
  "cbc:TaxCurrencyCode"?: string;
  /** BT-19 buyer accounting reference, e.g. the buyer's cost centre */
  "cbc:AccountingCost"?: string;
  "cbc:BuyerReference": string;
  "cac:InvoicePeriod"?: { "cbc:StartDate": string; "cbc:EndDate": string };
  "cac:OrderReference"?: { "cbc:ID": string; "cbc:SalesOrderID"?: string };
  "cac:BillingReference"?: { "cac:InvoiceDocumentReference": { "cbc:ID": string; "cbc:IssueDate": string } }[];
  /** BT-16 despatch advice */
  "cac:DespatchDocumentReference"?: DocumentReference;
  /** BT-15 receiving advice */
  "cac:ReceiptDocumentReference"?: DocumentReference;
  /** BT-17 tender or lot */
  "cac:OriginatorDocumentReference"?: DocumentReference;
  /** BT-12 contract */
  "cac:ContractDocumentReference"?: DocumentReference;
  /** BG-24 supporting documents and BT-18 invoiced object */
  "cac:AdditionalDocumentReference"?: (AdditionalDocumentReference | InvoicedObjectReference)[];
  /** BT-11 project; credit notes write it as cac:AdditionalDocumentReference (ubl.ts) */
  "cac:ProjectReference"?: DocumentReference;
  "cac:AccountingSupplierParty": { "cac:Party": Party };
  "cac:AccountingCustomerParty": { "cac:Party": Party };
  /** BG-10, if the invoice is payable to a party other than the seller. */
  "cac:PayeeParty"?: { "cac:PartyName": { "cbc:Name": string } };
  "cac:Delivery"?: Delivery;
  "cac:PaymentMeans"?: PaymentMeans[];
  "cac:PaymentTerms"?: { "cbc:Note": string };
  "cac:AllowanceCharge"?: DocumentAllowance[];
  "cac:TaxTotal": TaxTotal[];
  "cac:LegalMonetaryTotal": {
    "cbc:LineExtensionAmount": string;
    "cbc:LineExtensionAmount@currencyID": string;
    "cbc:TaxExclusiveAmount": string;
    "cbc:TaxExclusiveAmount@currencyID": string;
    "cbc:AllowanceTotalAmount"?: string;
    "cbc:AllowanceTotalAmount@currencyID"?: string;
    "cbc:TaxInclusiveAmount": string;
    "cbc:TaxInclusiveAmount@currencyID": string;
    "cbc:PrepaidAmount"?: string;
    "cbc:PrepaidAmount@currencyID"?: string;
    "cbc:PayableAmount": string;
    "cbc:PayableAmount@currencyID": string;
  };
  "cac:InvoiceLine": InvoiceLine[];
}

/** BR-17: the optional payee group BG-10 needs a name (BT-59) that is not the seller's. */
export function assertPayeeHasName(invoice: Invoice): void {
  const payee = invoice["cac:PayeeParty"];
  if (payee === undefined) return;
  const name = payee?.["cac:PartyName"]?.["cbc:Name"];
  if (typeof name !== "string" || !name.trim()) throw new TypeError("A separate payee requires a name (BT-59).");
  const seller = invoice["cac:AccountingSupplierParty"]["cac:Party"]["cac:PartyLegalEntity"]["cbc:RegistrationName"];
  if (name.trim() === seller.trim()) throw new TypeError("A separate payee must differ from the seller (BR-17).");
}

/** Purchase order line (BT-132) without surrounding white space; undefined if blank, as empty elements break PEPPOL-EN16931-R008. */
export function orderLineId(line: InvoiceLine): string | undefined {
  return line["cac:OrderLineReference"]?.["cbc:LineID"].trim() || undefined;
}
