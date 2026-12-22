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

describe("despatch advice reference (BT-16)", () => {
  const cii = (id: string) =>
    fixture("cii-prefixes.xml").replace(
      "</a:ApplicableHeaderTradeDelivery>",
      `<a:DespatchAdviceReferencedDocument><a:IssuerAssignedID>${id}</a:IssuerAssignedID></a:DespatchAdviceReferencedDocument></a:ApplicableHeaderTradeDelivery>`,
    );
  const ubl = (id: string) =>
    fixture("ubl-default-ns.xml").replace(
      "<agg:AccountingSupplierParty>",
      `<agg:DespatchDocumentReference><cbc:ID>${id}</cbc:ID></agg:DespatchDocumentReference><agg:AccountingSupplierParty>`,
    );

  it("reads it from CII with outer whitespace trimmed and leaves all other fields as they are", () => {
    expect(parseEInvoiceXml(cii(" LS-2026-0815 "))).toEqual({ ...parseEInvoiceXml(fixture("cii-prefixes.xml")), despatchAdviceReference: "LS-2026-0815" });
  });

  it("reads it from ZUGFeRD 1.0 EXTENDED (ram:ID in the legacy path)", () => {
    // ZUGFeRD 1.0 has no BT numbers: its schema (see ciiReferencedDocument in read-cii.ts) puts DespatchAdviceReferencedDocument with ID
    // in ApplicableSupplyChainTradeDelivery, after ActualDeliverySupplyChainEvent. The schema covers all profiles and does not check which
    // profile may use the element. Konik lists it as EXTENDED only, so the invoice is marked EXTENDED; the reader does not look at the profile.
    const base = fixture("zugferd1-comfort.xml").replace("1p0:comfort", "1p0:extended");
    const xml = base.replace(
      "</ram:ApplicableSupplyChainTradeDelivery>",
      "<ram:DespatchAdviceReferencedDocument><ram:ID>LS-2013-7</ram:ID></ram:DespatchAdviceReferencedDocument></ram:ApplicableSupplyChainTradeDelivery>",
    );
    expect(parseEInvoiceXml(xml)).toEqual({ ...parseEInvoiceXml(base), despatchAdviceReference: "LS-2013-7" });
  });

  it("reads it from UBL and leaves all other fields as they are", () => {
    expect(parseEInvoiceXml(ubl("LS-77"))).toEqual({ ...parseEInvoiceXml(fixture("ubl-default-ns.xml")), despatchAdviceReference: "LS-77" });
  });

  it("reads it from a UBL credit note", () => {
    const xml = fixture("ubl-creditnote-cbc-default.xml").replace(
      "<cac:AccountingSupplierParty>",
      "<cac:DespatchDocumentReference><ID>LS-12</ID></cac:DespatchDocumentReference><cac:AccountingSupplierParty>",
    );
    expect(parseEInvoiceXml(xml)).toEqual({ ...parseEInvoiceXml(fixture("ubl-creditnote-cbc-default.xml")), despatchAdviceReference: "LS-12" });
  });

  it("treats an empty or blank value as absent", () => {
    for (const xml of [cii(""), cii(" "), ubl(""), ubl(" ")]) expect(parseEInvoiceXml(xml).despatchAdviceReference).toBeUndefined();
  });

  it.each(["cii-prefixes.xml", "zugferd1-comfort.xml", "zugferd2-basicwl.xml", "ubl-default-ns.xml", "ubl-creditnote-cbc-default.xml"])(
    "returns undefined when absent (%s)",
    (name) => {
      expect(parseEInvoiceXml(fixture(name)).despatchAdviceReference).toBeUndefined();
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
