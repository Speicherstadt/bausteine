/*
 * Ergebnis des Lesens einer eingehenden E-Rechnung (lesen.ts). Beträge sind ganze Zahlen, nie Gleitkomma. Die drei
 * Einheiten sind Zahlen mit freiwilliger Marke, Aufbau wie `Einheit<E>` in Haben (packages/core/src/einheit.ts): Eine App
 * ohne eigene Einheiten nimmt sie als number, in Haben passen sie auf dessen Cents, BasisPoints und Millis.
 * Optionale Felder sind `?: T | undefined`, damit Apps mit exactOptionalPropertyTypes die Quellen prüfen können.
 */

/** Geldbetrag in Hundertsteln der Belegwährung: 12,34 € = 1234 */
export type Cents = number & { readonly __einheit?: "Cents" };
/** Steuersatz in Basispunkten: 19 % = 1900 */
export type BasisPoints = number & { readonly __einheit?: "BasisPoints" };
/** Menge in Tausendsteln: 1,5 Stunden = 1500 */
export type Millis = number & { readonly __einheit?: "Millis" };

/** Eingangsrechnung, aus CII oder UBL gelesen */
export interface IncomingInvoice {
  syntax: "cii" | "ubl";
  /** UNTDID 1001: 380 Rechnung, 381 Gutschrift, 384 Korrektur, ... */
  typeCode: string;
  isCreditNote: boolean;
  number: string;
  /** ISO-Datum YYYY-MM-DD */
  issueDate: string;
  dueDate?: string | undefined;
  currency: string;
  seller: IncomingSeller;
  /** Käufer (BG-7), soweit für die Erkennung eigener Rechnungen nötig: Name (BT-44) und USt-IdNr. (BT-48) */
  buyer?: IncomingBuyer | undefined;
  buyerReference?: string | undefined;
  /** Bestellnummer des Käufers (BT-13); UBL-Platzhalter „NA“ gilt als nicht angegeben */
  buyerOrderReference?: string | undefined;
  /** Auftragsnummer des Verkäufers (BT-14) */
  sellerOrderReference?: string | undefined;
  serviceFrom?: string | undefined;
  serviceTo?: string | undefined;
  /** Je Steuersatz; Vorzeichen: Gutschriften negativ */
  taxes: IncomingTax[];
  net: Cents;
  tax: Cents;
  /** Gesamtbetrag brutto (BT-112) */
  gross: Cents;
  /** Zahlbetrag (BT-115), nach Anzahlungen und Rundung */
  duePayable: Cents;
  lines: IncomingLine[];
  paymentReference?: string | undefined;
  iban?: string | undefined;
  /** Zahlungsbedingungen (BT-20), mehrere Angaben je Zeile; darin Skonto nach XRechnung (#SKONTO#…) */
  paymentTerms?: string | undefined;
  /** Vorausgegangene Rechnungen (BG-3: Nummer BT-25, Datum BT-26), etwa die Rechnung, die ein Storno aufhebt */
  precedingInvoices?: PrecedingInvoice[] | undefined;
}

export interface IncomingSeller {
  name: string;
  ustId?: string | undefined;
  steuernummer?: string | undefined;
  strasse?: string | undefined;
  plz?: string | undefined;
  ort?: string | undefined;
  land?: string | undefined;
  email?: string | undefined;
  iban?: string | undefined;
}

export interface IncomingBuyer {
  name?: string | undefined;
  ustId?: string | undefined;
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
