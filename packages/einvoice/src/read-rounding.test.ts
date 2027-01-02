import { describe, expect, it } from "vitest";
import { parseEInvoiceXml } from "./read.ts";

describe("parseEInvoiceXml: rounding amount (BT-114)", () => {
  // BT-114: BT-115 = BT-112 − BT-113 + BT-114 (EN 16931, BR-CO-16)
  const cii = (typeCode: string, rounding?: string, duePayable = "43.77") =>
    `<CrossIndustryInvoice><ExchangedDocument><ID>R-1</ID><TypeCode>${typeCode}</TypeCode><IssueDateTime><DateTimeString format="102">20270101</DateTimeString></IssueDateTime></ExchangedDocument>
    <SupplyChainTradeTransaction><ApplicableHeaderTradeAgreement><SellerTradeParty><Name>Shop</Name></SellerTradeParty></ApplicableHeaderTradeAgreement>
    <ApplicableHeaderTradeSettlement><InvoiceCurrencyCode>EUR</InvoiceCurrencyCode><SpecifiedTradeSettlementHeaderMonetarySummation>
    <TaxBasisTotalAmount>36.78</TaxBasisTotalAmount>${rounding === undefined ? "" : `<RoundingAmount>${rounding}</RoundingAmount>`}<GrandTotalAmount>43.77</GrandTotalAmount><DuePayableAmount>${duePayable}</DuePayableAmount>
    </SpecifiedTradeSettlementHeaderMonetarySummation></ApplicableHeaderTradeSettlement></SupplyChainTradeTransaction></CrossIndustryInvoice>`;
  const ubl = (root: "Invoice" | "CreditNote", rounding?: string, duePayable = "43.77") =>
    `<${root}><ID>R-1</ID><IssueDate>2027-01-01</IssueDate><DocumentCurrencyCode>EUR</DocumentCurrencyCode>
    <AccountingSupplierParty><Party><PartyName><Name>Shop</Name></PartyName></Party></AccountingSupplierParty>
    <LegalMonetaryTotal><TaxExclusiveAmount>36.78</TaxExclusiveAmount><TaxInclusiveAmount>43.77</TaxInclusiveAmount>
    ${rounding === undefined ? "" : `<PayableRoundingAmount>${rounding}</PayableRoundingAmount>`}<PayableAmount>${duePayable}</PayableAmount></LegalMonetaryTotal></${root}>`;

  it.each([
    ["CII", cii("380", "0.01", "43.78"), 1],
    ["CII negative", cii("380", "-0.01"), -1],
    ["CII absent", cii("380"), 0],
    ["CII credit note", cii("381", "0.01"), -1],
    ["UBL", ubl("Invoice", "0.01", "43.78"), 1],
    ["UBL negative", ubl("Invoice", "-0.01"), -1],
    ["UBL absent", ubl("Invoice"), 0],
    ["UBL credit note", ubl("CreditNote", "0.01"), -1],
  ])("reads the rounding amount (BT-114): %s", (_name, xml, rounding) => {
    const invoice = parseEInvoiceXml(xml);
    expect(invoice.rounding).toBe(rounding);
    expect(invoice.gross).toBe(invoice.isCreditNote ? -4377 : 4377);
  });

  it.each([
    ["CII", cii("380", "0.01", "43.78")],
    ["UBL", ubl("Invoice", "0.01", "43.78")],
  ])("keeps the amount due including rounding (BR-CO-16): %s", (_name, xml) => {
    expect(parseEInvoiceXml(xml)).toMatchObject({ gross: 4377, rounding: 1, duePayable: 4378 });
  });

  it.each([
    ["CII", cii("380", "0.005")],
    ["UBL", ubl("Invoice", "0.005")],
  ])("rejects a rounding amount with more than two decimals (BR-DEC-17): %s", (_name, xml) => {
    expect(() => parseEInvoiceXml(xml)).toThrow('Amount "0.005" has more than 2 decimal places');
  });
});
