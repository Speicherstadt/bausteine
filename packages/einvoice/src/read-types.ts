/*
 * Result of reading an incoming e-invoice (read.ts). Amounts are integers, never floating point. The three branded
 * unit types are numbers with an optional tag, matching `Einheit<E>` in Haben (packages/core/src/einheit.ts): an app
 * without branded units can use them as plain numbers. Optional fields use `?: T | undefined` so apps with
 * exactOptionalPropertyTypes can typecheck the sources directly.
 */

/** Monetary amount in hundredths of the document currency: 12.34 EUR = 1234 */
export type Cents = number & { readonly __unit?: "Cents" };
/** Tax rate in basis points: 19% = 1900 */
export type BasisPoints = number & { readonly __unit?: "BasisPoints" };
/** Quantity in thousandths: 1.5 hours = 1500 */
export type Millis = number & { readonly __unit?: "Millis" };

/** Incoming invoice parsed from CII or UBL */
export interface IncomingInvoice {
  syntax: "cii" | "ubl";
  /** UNTDID 1001: 380 commercial invoice, 381 credit note, 384 corrected invoice, ... */
  typeCode: string;
  isCreditNote: boolean;
  number: string;
  /** ISO date YYYY-MM-DD */
  issueDate: string;
  dueDate?: string | undefined;
  currency: string;
  seller: IncomingSeller;
  /** Buyer (BG-7), as far as needed to detect own invoices: name (BT-44) and VAT ID (BT-48) */
  buyer?: IncomingBuyer | undefined;
  buyerReference?: string | undefined;
  /** Buyer's purchase order reference (BT-13); UBL placeholder "NA" is treated as absent */
  buyerOrderReference?: string | undefined;
  /** Seller's sales order reference (BT-14) */
  sellerOrderReference?: string | undefined;
  /** Despatch advice reference (BT-16) */
  despatchAdviceReference?: string | undefined;
  /** Receiving advice reference (BT-15) */
  receivingAdviceReference?: string | undefined;
  /** Project reference (BT-11) */
  projectReference?: string | undefined;
  /** Contract reference (BT-12) */
  contractReference?: string | undefined;
  /** Tender or lot reference (BT-17) */
  tenderReference?: string | undefined;
  /** Invoiced object identifier (BT-18), e.g. a meter number */
  invoicedObjectIdentifier?: string | undefined;
  /** Scheme of the invoiced object (BT-18-1), UNTDID 1153 */
  invoicedObjectScheme?: string | undefined;
  /** Buyer accounting reference (BT-19), e.g. the buyer's cost centre */
  buyerAccountingReference?: string | undefined;
  serviceFrom?: string | undefined;
  serviceTo?: string | undefined;
  /** Per tax rate; sign: credit notes are negative */
  taxes: IncomingTax[];
  net: Cents;
  tax: Cents;
  /** Gross total (BT-112) */
  gross: Cents;
  /** Rounding amount (BT-114), part of BT-115 but not of BT-112; 0 if absent */
  rounding: Cents;
  /** Amount due for payment (BT-115), after prepayments and rounding */
  duePayable: Cents;
  lines: IncomingLine[];
  paymentReference?: string | undefined;
  iban?: string | undefined;
  /** Payment terms (BT-20), multiple entries joined by newline; includes XRechnung cash discount (#SKONTO#…) */
  paymentTerms?: string | undefined;
  /** Preceding invoices (BG-3: number BT-25, date BT-26), e.g. the invoice cancelled by a credit note */
  precedingInvoices?: PrecedingInvoice[] | undefined;
}

export interface IncomingSeller {
  name: string;
  vatId?: string | undefined;
  taxNumber?: string | undefined;
  street?: string | undefined;
  postalCode?: string | undefined;
  city?: string | undefined;
  country?: string | undefined;
  email?: string | undefined;
  iban?: string | undefined;
}

export interface IncomingBuyer {
  name?: string | undefined;
  vatId?: string | undefined;
}

export interface IncomingTax {
  rate: BasisPoints;
  /** UNCL 5305: S, Z, E, AE, K, G, O, L, M */
  category: string;
  base: Cents;
  tax: Cents;
}

export interface IncomingLine {
  description: string;
  quantity: Millis;
  unitCode?: string | undefined;
  net: Cents;
  taxRate: BasisPoints;
}

export interface PrecedingInvoice {
  number: string;
  issueDate?: string | undefined;
}
