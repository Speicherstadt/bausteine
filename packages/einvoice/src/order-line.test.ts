import { describe, expect, it } from "vitest";
import { invoice } from "../test-fixtures/invoice.ts";
import { ciiXml, type Invoice, ublXml } from "./index.ts";
import { type DocumentElement, readEInvoiceDocument } from "./read-document.ts";

/*
 * Purchase order line (BT-132, EN 16931-1). Element order follows LineTradeAgreementType of
 * CrossIndustryInvoice_ReusableAggregateBusinessInformationEntity_100pD16B.xsd and InvoiceLineType / CreditNoteLineType of
 * UBL-CommonAggregateComponents-2.1.xsd (validator-configuration-xrechnung v2026-08-31).
 */

const flat = (xml: string) => xml.replace(/>\s+</g, "><");
const creditNote = (data: Invoice): Invoice => ({ ...data, "cbc:InvoiceTypeCode": "381" });
const line = invoice["cac:InvoiceLine"][0]!;
const withLines = (...orderLines: (string | undefined)[]): Invoice => ({
  ...invoice,
  "cac:InvoiceLine": orderLines.map((id, index) => ({
    ...line,
    "cbc:ID": String(index + 1),
    "cac:OrderLineReference": id === undefined ? undefined : { "cbc:LineID": id },
  })),
});

const WRITERS = [
  ["XRechnung CII", (data: Invoice) => ciiXml(data, "xrechnung")],
  ["Factur-X", (data: Invoice) => ciiXml(data, "factur-x")],
  ["UBL invoice", ublXml],
  ["UBL credit note", (data: Invoice) => ublXml(creditNote(data))],
] as const;

/** Values of a business term in document order, read back independently of the writers */
function values(node: DocumentElement, term: string): string[] {
  return [...(node.term === term && node.value !== undefined ? [node.value] : []), ...node.children.flatMap((child) => values(child, term))];
}

describe("purchase order line BT-132", () => {
  it.each(["xrechnung", "factur-x"] as const)("CII %s: before the net price", (profile) => {
    expect(flat(ciiXml(withLines("20"), profile))).toContain(
      "<ram:SpecifiedLineTradeAgreement><ram:BuyerOrderReferencedDocument><ram:LineID>20</ram:LineID></ram:BuyerOrderReferencedDocument><ram:NetPriceProductTradePrice>",
    );
  });

  it.each([
    ["invoice", ublXml],
    ["credit note", (data: Invoice) => ublXml(creditNote(data))],
  ] as const)("UBL %s: between line amount and allowance", (_name, write) => {
    const allowance = {
      "cbc:ChargeIndicator": "false",
      "cbc:AllowanceChargeReasonCode": "95",
      "cbc:AllowanceChargeReason": "Discount",
      "cbc:Amount": "1.00",
      "cbc:Amount@currencyID": "EUR",
    } as const;
    const data = { ...invoice, "cac:InvoiceLine": [{ ...line, "cac:OrderLineReference": { "cbc:LineID": "20" }, "cac:AllowanceCharge": [allowance] }] };
    expect(flat(write(data))).toContain(
      "</cbc:LineExtensionAmount><cac:OrderLineReference><cbc:LineID>20</cbc:LineID></cac:OrderLineReference><cac:AllowanceCharge>",
    );
  });

  it.each(WRITERS)("%s: each line keeps its own order line", (_name, write) => {
    const { root } = readEInvoiceDocument(write(withLines("2", undefined, "A <1> & B")));
    expect(values(root, "BT-126")).toEqual(["1", "2", "3"]);
    expect(values(root, "BT-132")).toEqual(["2", "A <1> & B"]);
  });

  it.each(WRITERS)("%s: trims the order line", (_name, write) => {
    expect(write(withLines(" 20\t"))).toBe(write(withLines("20")));
  });

  // An empty element breaks PEPPOL-EN16931-R008
  it.each(WRITERS)("%s: a missing or blank order line leaves the XML unchanged", (_name, write) => {
    const without = write({ ...invoice, "cac:InvoiceLine": [{ ...line, "cbc:ID": "1" }] });
    expect(without).not.toMatch(/OrderLineReference|BuyerOrderReferencedDocument/);
    for (const id of [undefined, "", " \t "]) expect(write(withLines(id))).toBe(without);
  });
});
