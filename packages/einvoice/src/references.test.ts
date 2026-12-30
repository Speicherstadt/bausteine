import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { invoice } from "../test-fixtures/invoice.ts";
import { ciiXml, type IncomingInvoice, type Invoice, parseEInvoiceXml, ublXml } from "./index.ts";

/*
 * Document-level references BT-11 to BT-19 (EN 16931-1). Positions follow EN 16931-3-2 (UBL) and EN 16931-3-3 (CII) as in
 * itplr-kosit/xrechnung-visualization @ a144a93 (cii-xr.xsl, ubl-invoice-xr.xsl, ubl-creditnote-xr.xsl); element order follows
 * UBL-Invoice-2.1.xsd, UBL-CreditNote-2.1.xsd and CrossIndustryInvoice_100pD16B.xsd (validator-configuration-xrechnung v2026-08-31).
 */

const withReferences: Invoice = {
  ...invoice,
  "cbc:AccountingCost": "KST-4400",
  "cac:OrderReference": { "cbc:ID": "PO-4711", "cbc:SalesOrderID": "AB-99" },
  "cac:DespatchDocumentReference": { "cbc:ID": "LS-0815" },
  "cac:ReceiptDocumentReference": { "cbc:ID": "WE-0042" },
  "cac:OriginatorDocumentReference": { "cbc:ID": "VG-2026-3 Los 2" },
  "cac:ContractDocumentReference": { "cbc:ID": "RV-2026-17" },
  "cac:AdditionalDocumentReference": [
    { "cbc:ID": "ZN-123456", "cbc:ID@schemeID": "MG", "cbc:DocumentTypeCode": "130" },
    {
      "cbc:ID": "Anlage-1",
      "cac:Attachment": {
        "cbc:EmbeddedDocumentBinaryObject": "SGFsbG8=",
        "cbc:EmbeddedDocumentBinaryObject@mimeCode": "text/csv",
        "cbc:EmbeddedDocumentBinaryObject@filename": "liste.csv",
      },
    },
  ],
  "cac:ProjectReference": { "cbc:ID": "Projekt <Alpha>" },
};

const multipleReferences: Invoice = {
  ...withReferences,
  "cac:BillingReference": [
    { "cac:InvoiceDocumentReference": { "cbc:ID": "RE-1", "cbc:IssueDate": "2026-10-01" } },
    { "cac:InvoiceDocumentReference": { "cbc:ID": "RE-2", "cbc:IssueDate": "2026-09-10" } },
  ],
};

const read: Partial<IncomingInvoice> = {
  projectReference: "Projekt <Alpha>",
  contractReference: "RV-2026-17",
  buyerOrderReference: "PO-4711",
  sellerOrderReference: "AB-99",
  receivingAdviceReference: "WE-0042",
  despatchAdviceReference: "LS-0815",
  tenderReference: "VG-2026-3 Los 2",
  invoicedObjectIdentifier: "ZN-123456",
  invoicedObjectScheme: "MG",
  buyerAccountingReference: "KST-4400",
};

const fixture = (name: string) => readFileSync(new URL(`../test-fixtures/read/${name}`, import.meta.url), "utf8");
const flat = (xml: string) => xml.replace(/>\s+</g, "><");
const creditNote = (data: Invoice): Invoice => ({ ...data, "cbc:InvoiceTypeCode": "381" });
const cii = (tag: string, id: string) => `<ram:${tag}><ram:IssuerAssignedID>${id}</ram:IssuerAssignedID></ram:${tag}>`;

const WRITERS = [
  ["XRechnung CII", (data: Invoice) => ciiXml(data, "xrechnung")],
  ["Factur-X", (data: Invoice) => ciiXml(data, "factur-x")],
  ["UBL invoice", ublXml],
  ["UBL credit note", (data: Invoice) => ublXml(creditNote(data))],
] as const;

describe("references BT-11 to BT-19", () => {
  it.each(["xrechnung", "factur-x"] as const)("CII %s: agreement, delivery and settlement in schema order", (profile) => {
    const xml = flat(ciiXml(withReferences, profile));
    expect(xml).toContain(
      `${cii("SellerOrderReferencedDocument", "AB-99")}${cii("BuyerOrderReferencedDocument", "PO-4711")}${cii("ContractReferencedDocument", "RV-2026-17")}` +
        "<ram:AdditionalReferencedDocument><ram:IssuerAssignedID>VG-2026-3 Los 2</ram:IssuerAssignedID><ram:TypeCode>50</ram:TypeCode></ram:AdditionalReferencedDocument>" +
        "<ram:AdditionalReferencedDocument><ram:IssuerAssignedID>ZN-123456</ram:IssuerAssignedID><ram:TypeCode>130</ram:TypeCode><ram:ReferenceTypeCode>MG</ram:ReferenceTypeCode></ram:AdditionalReferencedDocument>" +
        "<ram:AdditionalReferencedDocument><ram:IssuerAssignedID>Anlage-1</ram:IssuerAssignedID><ram:TypeCode>916</ram:TypeCode>",
    );
    // ProcuringProjectType requires a name; the CEN example CII_example5.xml writes "Project reference"
    expect(xml).toContain(
      "<ram:SpecifiedProcuringProject><ram:ID>Projekt &lt;Alpha&gt;</ram:ID><ram:Name>Project reference</ram:Name></ram:SpecifiedProcuringProject></ram:ApplicableHeaderTradeAgreement>",
    );
    expect(xml).toContain(
      `${cii("DespatchAdviceReferencedDocument", "LS-0815")}${cii("ReceivingAdviceReferencedDocument", "WE-0042")}</ram:ApplicableHeaderTradeDelivery>`,
    );
    expect(xml).toContain(
      "<ram:ReceivableSpecifiedTradeAccountingAccount><ram:ID>KST-4400</ram:ID></ram:ReceivableSpecifiedTradeAccountingAccount></ram:ApplicableHeaderTradeSettlement>",
    );
  });

  it.each(["xrechnung", "factur-x"] as const)("CII %s: only the first preceding invoice, before BT-19 (D16B)", (profile) => {
    const xml = ciiXml(multipleReferences, profile);
    expect(xml.match(/<ram:InvoiceReferencedDocument>/g)).toHaveLength(1);
    expect(parseEInvoiceXml(xml).precedingInvoices).toEqual([{ number: "RE-1", issueDate: "2026-10-01" }]);
    expect(flat(xml)).toContain("</ram:InvoiceReferencedDocument><ram:ReceivableSpecifiedTradeAccountingAccount>");
  });

  it("UBL retains every preceding invoice, even after writing CII", () => {
    ciiXml(multipleReferences, "xrechnung");
    expect(parseEInvoiceXml(ublXml(multipleReferences)).precedingInvoices).toEqual([
      { number: "RE-1", issueDate: "2026-10-01" },
      { number: "RE-2", issueDate: "2026-09-10" },
    ]);
  });

  it("UBL invoice: order of UBL-Invoice-2.1.xsd", () => {
    const xml = flat(ublXml(withReferences));
    expect(xml).toContain("<cbc:AccountingCost>KST-4400</cbc:AccountingCost><cbc:BuyerReference>");
    expect(xml).toContain(
      "<cac:DespatchDocumentReference><cbc:ID>LS-0815</cbc:ID></cac:DespatchDocumentReference>" +
        "<cac:ReceiptDocumentReference><cbc:ID>WE-0042</cbc:ID></cac:ReceiptDocumentReference>" +
        "<cac:OriginatorDocumentReference><cbc:ID>VG-2026-3 Los 2</cbc:ID></cac:OriginatorDocumentReference>" +
        "<cac:ContractDocumentReference><cbc:ID>RV-2026-17</cbc:ID></cac:ContractDocumentReference>" +
        '<cac:AdditionalDocumentReference><cbc:ID schemeID="MG">ZN-123456</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode></cac:AdditionalDocumentReference>' +
        "<cac:AdditionalDocumentReference><cbc:ID>Anlage-1</cbc:ID>",
    );
    expect(xml).toContain("<cac:ProjectReference><cbc:ID>Projekt &lt;Alpha&gt;</cbc:ID></cac:ProjectReference><cac:AccountingSupplierParty>");
  });

  it("UBL credit note: project as type 50 (UBL-SR-43) and order of UBL-CreditNote-2.1.xsd", () => {
    const xml = flat(ublXml(creditNote(withReferences)));
    expect(xml).not.toContain("cac:ProjectReference");
    expect(xml).toContain(
      "<cac:ReceiptDocumentReference><cbc:ID>WE-0042</cbc:ID></cac:ReceiptDocumentReference>" +
        "<cac:ContractDocumentReference><cbc:ID>RV-2026-17</cbc:ID></cac:ContractDocumentReference>" +
        "<cac:AdditionalDocumentReference><cbc:ID>Projekt &lt;Alpha&gt;</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode></cac:AdditionalDocumentReference>" +
        '<cac:AdditionalDocumentReference><cbc:ID schemeID="MG">ZN-123456</cbc:ID><cbc:DocumentTypeCode>130</cbc:DocumentTypeCode></cac:AdditionalDocumentReference>' +
        "<cac:AdditionalDocumentReference><cbc:ID>Anlage-1</cbc:ID>",
    );
    expect(xml).toContain(
      "</cac:AdditionalDocumentReference><cac:OriginatorDocumentReference><cbc:ID>VG-2026-3 Los 2</cbc:ID></cac:OriginatorDocumentReference><cac:AccountingSupplierParty>",
    );
  });

  it.each(WRITERS)("%s: the reader returns every reference", (_name, write) => {
    expect(parseEInvoiceXml(write(withReferences))).toMatchObject(read);
  });

  it.each(WRITERS)("%s: each reference on its own, and none without", (_name, write) => {
    const single: Partial<Invoice>[] = [
      { "cac:ProjectReference": { "cbc:ID": "R-1" } },
      { "cac:ContractDocumentReference": { "cbc:ID": "R-1" } },
      { "cac:ReceiptDocumentReference": { "cbc:ID": "R-1" } },
      { "cac:OriginatorDocumentReference": { "cbc:ID": "R-1" } },
      { "cac:AdditionalDocumentReference": [{ "cbc:ID": "R-1", "cbc:DocumentTypeCode": "130" }] },
      { "cbc:AccountingCost": "R-1" },
    ];
    const names = [
      "projectReference",
      "contractReference",
      "receivingAdviceReference",
      "tenderReference",
      "invoicedObjectIdentifier",
      "buyerAccountingReference",
    ];
    const none = parseEInvoiceXml(write(invoice));
    for (const name of [...names, "invoicedObjectScheme"]) expect(none).toHaveProperty(name, undefined);
    single.forEach((reference, index) => {
      expect(parseEInvoiceXml(write({ ...invoice, ...reference }))).toEqual({ ...none, [names[index]!]: "R-1" });
    });
  });

  it.each(WRITERS)("%s: treats an undefined reference as omitted", (_name, write) => {
    const absent: Partial<Invoice>[] = [
      { "cac:ProjectReference": undefined },
      { "cac:ContractDocumentReference": undefined },
      { "cac:DespatchDocumentReference": undefined },
      { "cac:ReceiptDocumentReference": undefined },
      { "cac:OriginatorDocumentReference": undefined },
      { "cac:AdditionalDocumentReference": undefined },
      { "cbc:AccountingCost": undefined },
    ];
    for (const reference of absent) expect(write({ ...invoice, ...reference })).toBe(write(invoice));
  });

  it.each(WRITERS)("%s: omits an empty scheme of the invoiced object (BT-18-1, BR-CL-07)", (_name, write) => {
    const object = { "cbc:ID": "ZN-1", "cbc:DocumentTypeCode": "130" } as const;
    expect(write({ ...invoice, "cac:AdditionalDocumentReference": [{ ...object, "cbc:ID@schemeID": "" }] })).toBe(
      write({ ...invoice, "cac:AdditionalDocumentReference": [object] }),
    );
  });

  it.each(["380", "381"])("UBL %s: buyer accounting reference (BT-19) after the tax currency", (type) => {
    const foreign = { "cbc:InvoiceTypeCode": type, "cbc:DocumentCurrencyCode": "USD", "cbc:TaxCurrencyCode": "EUR", "cbc:AccountingCost": "KST-1" };
    expect(flat(ublXml({ ...invoice, ...foreign }))).toContain(
      "<cbc:TaxCurrencyCode>EUR</cbc:TaxCurrencyCode><cbc:AccountingCost>KST-1</cbc:AccountingCost><cbc:BuyerReference>",
    );
  });

  it("UBL invoice: a document of type 50 is not the project (ubl-invoice-xr.xsl reads cac:ProjectReference)", () => {
    const base = fixture("ubl-default-ns.xml");
    const xml = base.replace(
      "<agg:AccountingSupplierParty>",
      "<agg:AdditionalDocumentReference><cbc:ID>X-50</cbc:ID><cbc:DocumentTypeCode>50</cbc:DocumentTypeCode></agg:AdditionalDocumentReference><agg:AccountingSupplierParty>",
    );
    expect(xml).not.toBe(base);
    expect(parseEInvoiceXml(xml)).toEqual(parseEInvoiceXml(base));
  });

  it("ZUGFeRD 1.0: contract, receiving advice, tender and invoiced object with ram:ID", () => {
    const base = fixture("zugferd1-comfort.xml").replace("1p0:comfort", "1p0:extended");
    const xml = base
      .replace(
        "</ram:ApplicableSupplyChainTradeAgreement>",
        "<ram:ContractReferencedDocument><ram:ID>RV-1</ram:ID></ram:ContractReferencedDocument>" +
          "<ram:AdditionalReferencedDocument><ram:TypeCode>50</ram:TypeCode><ram:ID>L-1</ram:ID></ram:AdditionalReferencedDocument>" +
          "<ram:AdditionalReferencedDocument><ram:TypeCode>130</ram:TypeCode><ram:ID>Z-1</ram:ID><ram:ReferenceTypeCode>MG</ram:ReferenceTypeCode></ram:AdditionalReferencedDocument>" +
          "</ram:ApplicableSupplyChainTradeAgreement>",
      )
      .replace(
        "</ram:ApplicableSupplyChainTradeDelivery>",
        "<ram:ReceivingAdviceReferencedDocument><ram:ID>WE-1</ram:ID></ram:ReceivingAdviceReferencedDocument></ram:ApplicableSupplyChainTradeDelivery>",
      );
    expect(parseEInvoiceXml(xml)).toEqual({
      ...parseEInvoiceXml(base),
      contractReference: "RV-1",
      receivingAdviceReference: "WE-1",
      tenderReference: "L-1",
      invoicedObjectIdentifier: "Z-1",
      invoicedObjectScheme: "MG",
    });
  });

  it("does not read a supporting document (BG-24, type 916) as tender or invoiced object", () => {
    const supporting = { ...invoice, "cac:AdditionalDocumentReference": withReferences["cac:AdditionalDocumentReference"]!.slice(1) };
    for (const [, write] of WRITERS) {
      const parsed = parseEInvoiceXml(write(supporting));
      expect(parsed.tenderReference).toBeUndefined();
      expect(parsed.invoicedObjectIdentifier).toBeUndefined();
      expect(parsed.projectReference).toBeUndefined();
    }
  });
});
