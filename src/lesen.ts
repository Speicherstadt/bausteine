import { XMLParser, XMLValidator } from "fast-xml-parser";
import { EInvoiceParseError } from "./lesen-baum.ts";
import { parseCii } from "./lesen-cii.ts";
import type { IncomingInvoice } from "./lesen-typen.ts";
import { parseUbl } from "./lesen-ubl.ts";

/*
 * Eingehende E-Rechnungen aus XML lesen: XRechnung als CII oder UBL, das CII von ZUGFeRD 1/2 und Factur-X. Ohne Node-Module,
 * damit es auch im Browser läuft (lesen-browser.test.ts prüft das); Dateien und PDFs liest lesen-pdf.ts. Das Ergebnis enthält,
 * was eine Buchhaltung für einen Beleg braucht (Verkäufer, Nummer, Daten, Beträge je Steuersatz, Positionen), nicht alle
 * Felder der EN 16931. Beträge exakt in Cent; mehr als zwei Nachkommastellen bei Summen sind ein Fehler.
 */

export { EInvoiceParseError } from "./lesen-baum.ts";
export type * from "./lesen-typen.ts";

/** Ergebnis von tryParseEInvoiceXml: die Rechnung oder die Meldung, warum sie sich nicht lesen ließ */
export type EInvoiceReadResult = { ok: true; value: IncomingInvoice } | { ok: false; error: string };

const parser = new XMLParser({
  removeNSPrefix: true,
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  parseTagValue: false,
  parseAttributeValue: false,
  ignoreDeclaration: true,
  ignorePiTags: true,
  trimValues: true,
  // dekodiert auch numerische Zeichenreferenzen (&#252;)
  htmlEntities: true,
});

/**
 * Liest eine E-Rechnung im Format CII (ZUGFeRD 1/2, Factur-X, XRechnung) oder UBL (Invoice, CreditNote).
 * EInvoiceParseError: kein XML, keine E-Rechnung, Pflichtangabe fehlt oder Betrag unlesbar.
 */
export function parseEInvoiceXml(xml: string): IncomingInvoice {
  const source = xml.replace(/^﻿/, "");
  const valid = XMLValidator.validate(source);
  if (valid !== true) {
    throw new EInvoiceParseError(`Kein gültiges XML (Zeile ${valid.err.line}): ${valid.err.msg}`);
  }
  let tree: Record<string, unknown>;
  try {
    tree = parser.parse(source) as Record<string, unknown>;
  } catch (error) {
    throw new EInvoiceParseError(`XML konnte nicht gelesen werden: ${(error as Error).message}`);
  }
  const rootName = Object.keys(tree).find((key) => !key.startsWith("?") && !key.startsWith("#"));
  const root = rootName ? tree[rootName] : undefined;
  switch (rootName) {
    case "CrossIndustryInvoice":
    case "CrossIndustryDocument":
      return finish(parseCii(root));
    case "Invoice":
    case "CreditNote":
      return finish(parseUbl(root, rootName === "CreditNote"));
    default:
      throw new EInvoiceParseError(rootName ? `Unbekanntes XML-Format <${rootName}>: keine E-Rechnung (CII oder UBL)` : "Leeres XML-Dokument");
  }
}

/** Wie parseEInvoiceXml, aber die Meldung eines EInvoiceParseError als Wert statt als Ausnahme */
export function tryParseEInvoiceXml(xml: string): EInvoiceReadResult {
  try {
    return { ok: true, value: parseEInvoiceXml(xml) };
  } catch (error) {
    if (error instanceof EInvoiceParseError) return { ok: false, error: error.message };
    throw error;
  }
}

/** Gutschriften negativ */
function finish(invoice: IncomingInvoice): IncomingInvoice {
  if (!invoice.isCreditNote) return invoice;
  const neg = (value: number) => -value || 0;
  return {
    ...invoice,
    taxes: invoice.taxes.map((t) => ({ ...t, base: neg(t.base), tax: neg(t.tax) })),
    net: neg(invoice.net),
    tax: neg(invoice.tax),
    gross: neg(invoice.gross),
    duePayable: neg(invoice.duePayable),
    lines: invoice.lines.map((line) => ({ ...line, net: neg(line.net) })),
  };
}
