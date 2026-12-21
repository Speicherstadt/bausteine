import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseEInvoiceXml } from "./read.ts";

/* Single fields of the reader, each added to an external invoice from test-fixtures/read */

const fixture = (name: string) => readFileSync(new URL(`../test-fixtures/read/${name}`, import.meta.url), "utf8");

describe("purchase order (BT-13) and sales order (BT-14)", () => {
  const orders = (xml: string) => {
    const { buyerOrderReference, sellerOrderReference } = parseEInvoiceXml(xml);
    return { buyerOrderReference, sellerOrderReference };
  };

  it("reads both from CII with outer whitespace trimmed", () => {
    const xml = fixture("cii-prefixes.xml").replace(
      "</a:ApplicableHeaderTradeAgreement>",
      "<a:SellerOrderReferencedDocument><a:IssuerAssignedID> AB-99 </a:IssuerAssignedID></a:SellerOrderReferencedDocument>" +
        "<a:BuyerOrderReferencedDocument><a:IssuerAssignedID>PO-4711</a:IssuerAssignedID></a:BuyerOrderReferencedDocument></a:ApplicableHeaderTradeAgreement>",
    );
    expect(orders(xml)).toEqual({ buyerOrderReference: "PO-4711", sellerOrderReference: "AB-99" });
  });

  it("reads purchase order reference from ZUGFeRD 1.0 (ram:ID in legacy path)", () => {
    const xml = fixture("zugferd1-comfort.xml").replace(
      "</ram:ApplicableSupplyChainTradeAgreement>",
      "<ram:BuyerOrderReferencedDocument><ram:ID>PO-2013-1</ram:ID></ram:BuyerOrderReferencedDocument></ram:ApplicableSupplyChainTradeAgreement>",
    );
    expect(orders(xml)).toEqual({ buyerOrderReference: "PO-2013-1", sellerOrderReference: undefined });
  });

  it("reads both from UBL", () => {
    const xml = fixture("ubl-default-ns.xml").replace(
      "<agg:AccountingSupplierParty>",
      "<agg:OrderReference><cbc:ID>PO-4711</cbc:ID><cbc:SalesOrderID>AB-99</cbc:SalesOrderID></agg:OrderReference><agg:AccountingSupplierParty>",
    );
    expect(orders(xml)).toEqual({ buyerOrderReference: "PO-4711", sellerOrderReference: "AB-99" });
  });

  it('UBL: "NA" or blank buyer order reference is treated as absent while keeping sales order', () => {
    for (const id of ["NA", " "]) {
      const xml = fixture("ubl-default-ns.xml").replace(
        "<agg:AccountingSupplierParty>",
        `<agg:OrderReference><cbc:ID>${id}</cbc:ID><cbc:SalesOrderID>AB-99</cbc:SalesOrderID></agg:OrderReference><agg:AccountingSupplierParty>`,
      );
      expect(orders(xml)).toEqual({ buyerOrderReference: undefined, sellerOrderReference: "AB-99" });
    }
  });

  it("reads both from a UBL credit note", () => {
    const xml = fixture("ubl-creditnote-cbc-default.xml").replace(
      "<cac:AccountingSupplierParty>",
      "<cac:OrderReference><ID>PO-12</ID><SalesOrderID>AB-12</SalesOrderID></cac:OrderReference><cac:AccountingSupplierParty>",
    );
    expect(orders(xml)).toEqual({ buyerOrderReference: "PO-12", sellerOrderReference: "AB-12" });
  });

  it.each(["cii-prefixes.xml", "zugferd1-comfort.xml", "zugferd2-basicwl.xml", "ubl-default-ns.xml", "ubl-creditnote-cbc-default.xml"])(
    "returns undefined for both when absent (%s)",
    (name) => {
      expect(orders(fixture(name))).toEqual({ buyerOrderReference: undefined, sellerOrderReference: undefined });
    },
  );
});

describe("payment terms (BT-20)", () => {
  // Cash discount lines as in example 01.10a of the XRechnung test suite (itplr-kosit/xrechnung-testsuite)
  const skonto = "#SKONTO#TAGE=7#PROZENT=2.00#\n#SKONTO#TAGE=14#PROZENT=1.00#\n";

  it("reads payment terms from CII, joining multiple entries by newline", () => {
    const xml = fixture("cii-prefixes.xml").replace(
      "<a:SpecifiedTradePaymentTerms>",
      `<a:SpecifiedTradePaymentTerms><a:Description>${skonto}</a:Description></a:SpecifiedTradePaymentTerms><a:SpecifiedTradePaymentTerms><a:Description>Zahlbar ohne Abzug in 30 Tagen</a:Description>`,
    );
    expect(parseEInvoiceXml(xml).paymentTerms).toBe("#SKONTO#TAGE=7#PROZENT=2.00#\n#SKONTO#TAGE=14#PROZENT=1.00#\nZahlbar ohne Abzug in 30 Tagen");
    expect(parseEInvoiceXml(fixture("zugferd1-comfort.xml")).paymentTerms).toBe("Zahlbar innerhalb 30 Tagen netto");
  });

  it("reads payment terms from UBL", () => {
    const xml = fixture("ubl-default-ns.xml").replace(
      "<agg:PaymentMeans>",
      `<agg:PaymentTerms><cbc:Note>${skonto}</cbc:Note></agg:PaymentTerms><agg:PaymentMeans>`,
    );
    expect(parseEInvoiceXml(xml).paymentTerms).toBe("#SKONTO#TAGE=7#PROZENT=2.00#\n#SKONTO#TAGE=14#PROZENT=1.00#");
    expect(parseEInvoiceXml(fixture("ubl-default-ns.xml")).paymentTerms).toBeUndefined();
  });
});
