import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { type DocumentElement, type EInvoiceDocument, readEInvoiceDocument } from "./read-document.ts";
import { readEInvoice, readEInvoiceXml } from "./read-pdf.ts";
import { EInvoiceParseError } from "./read-tree.ts";

const fixture = (path: string) => readFileSync(new URL(`../test-fixtures/${path}`, import.meta.url), "utf8");

const elements = (element: DocumentElement): DocumentElement[] => [element, ...element.children.flatMap(elements)];
const all = (document: EInvoiceDocument) => elements(document.root);
const byTerm = (document: EInvoiceDocument, term: string) => all(document).filter((element) => element.term === term);
const valuesAt = (document: EInvoiceDocument, term: string) => byTerm(document, term).map((element) => element.value);

/** BT-1 to BT-165; EN 16931-1 has no BT-4 */
const BUSINESS_TERMS = Array.from({ length: 165 }, (_, i) => `BT-${i + 1}`).filter((term) => term !== "BT-4");

const GROUPS = Array.from({ length: 32 }, (_, i) => `BG-${i + 1}`);

/*
 * In the *-all-terms.xml fixtures every value that is free to choose names the business term of its element, following
 * the paths of cii-xr.xsl, ubl-invoice-xr.xsl and ubl-creditnote-xr.xsl (itplr-kosit/xrechnung-visualization @ a144a93).
 */
describe.each([
  // CII: BT-82 is an element of its own, BG-19 has no element
  { file: "cii-all-terms.xml", syntax: "cii", missingTerms: [], missingGroups: ["BG-19"] },
  // UBL: the subject code BT-21 is part of the note, BG-1 and BG-2 have no element
  { file: "ubl-invoice-all-terms.xml", syntax: "ubl", missingTerms: ["BT-21"], missingGroups: ["BG-1", "BG-2"] },
  { file: "ubl-creditnote-all-terms.xml", syntax: "ubl", missingTerms: ["BT-21"], missingGroups: ["BG-1", "BG-2"] },
])("business terms in $file", ({ file, syntax, missingTerms, missingGroups }) => {
  const document = readEInvoiceDocument(fixture(`document/${file}`));

  it("puts each term on the element that names it", () => {
    expect(document.syntax).toBe(syntax);
    const named = all(document).filter((element) => /^BT-\d+$/.test(element.value ?? ""));
    expect(named.map((element) => `${element.name} ${element.value}: ${element.term}`)).toEqual(
      named.map((element) => `${element.name} ${element.value}: ${element.value}`),
    );
  });

  it("knows every term and group of EN 16931-1 the syntax has an element for", () => {
    const found = new Set(all(document).flatMap((element) => [element.term, ...Object.values(element.attributeTerms ?? {})]));
    expect([...BUSINESS_TERMS, ...GROUPS].filter((term) => !found.has(term))).toEqual([...missingTerms, ...missingGroups]);
  });

  it("tells the terms apart that the value does not name", () => {
    expect(valuesAt(document, "BT-5")).toEqual(["EUR"]);
    expect(valuesAt(document, "BT-6")).toEqual(["SEK"]);
    const unit = all(document).find((element) => element.term === "BT-129");
    expect([unit?.attributes.unitCode, unit?.attributeTerms]).toEqual(["HUR", { unitCode: "BT-130" }]);
  });
});

/** The entities that the fixtures use */
const decoded = (text: string) => text.replaceAll("&amp;", "&").replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));

/** Every text and attribute value of the XML, read without the parser under test; only for XML without CDATA */
function valuesOfXml(xml: string): string[] {
  const body = xml.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, "");
  const texts = [...body.matchAll(/>([^<]+)</g)].map((match) => decoded(match[1] as string).trim()).filter(Boolean);
  const attributes = [...body.matchAll(/\s([\w:]+)="([^"]*)"/g)].filter((match) => !match[1]?.startsWith("xmlns")).map((match) => decoded(match[2] as string));
  return [...texts, ...attributes].sort();
}

describe("completeness", () => {
  it.each([
    "read/cii-prefixes.xml",
    "read/ubl-default-ns.xml",
    "read/ubl-creditnote-cbc-default.xml",
    "read/zugferd1-comfort.xml",
    "read/zugferd2-basicwl.xml",
    "document/cii-all-terms.xml",
    "document/ubl-invoice-all-terms.xml",
    "document/ubl-creditnote-all-terms.xml",
  ])("keeps every text and attribute value of %s", (file) => {
    const xml = fixture(file);
    const values = all(readEInvoiceDocument(xml)).flatMap((element) => [...(element.value ? [element.value] : []), ...Object.values(element.attributes)]);
    expect(values.sort()).toEqual(valuesOfXml(xml));
  });

  it("keeps elements without a term under their path, in the order of the document", () => {
    const document = readEInvoiceDocument("<Invoice><ID>1</ID><Extra><Deep a='x'>y</Deep></Extra><ID>2</ID></Invoice>");
    expect(document.root.children.map((child) => child.name)).toEqual(["ID", "Extra", "ID"]);
    expect(document.root.children[1]).toEqual({
      name: "Extra",
      attributes: {},
      children: [{ name: "Deep", value: "y", attributes: { a: "x" }, children: [] }],
    });
  });

  it("keeps the white space inside a value that CDATA splits", () => {
    const document = readEInvoiceDocument("<Invoice><Note> Zahlbar <![CDATA[<sofort> ]]> netto </Note></Invoice>");
    expect(valuesAt(document, "BT-22")).toEqual(["Zahlbar <sofort>  netto"]);
  });

  it("gives ZUGFeRD 1.0 no terms", () => {
    const document = readEInvoiceDocument(fixture("read/zugferd1-comfort.xml"));
    expect(document.syntax).toBe("cii");
    expect(all(document).filter((element) => element.term)).toEqual([]);
  });
});

describe("invoices that read.ts rejects or changes", () => {
  it("reads an invoice without number", () => {
    const xml = fixture("read/cii-prefixes.xml").replace(/<([\w]+):ID>RE-2026\/0815<\/\1:ID>/, "");
    expect(xml).not.toContain(">RE-2026/0815<");
    expect(valuesAt(readEInvoiceDocument(xml), "BT-1")).toEqual([]);
    expect(valuesAt(readEInvoiceDocument(xml), "BT-27")).toEqual(["Netzwerk Hosting GmbH"]);
  });

  it("keeps the signs of a credit note", () => {
    const xml = fixture("document/ubl-creditnote-all-terms.xml").replace(">BT-115<", ">119.00<").replace(">BT-112<", ">-1.000<");
    const document = readEInvoiceDocument(xml);
    expect(valuesAt(document, "BT-115")).toEqual(["119.00"]);
    expect(valuesAt(document, "BT-112")).toEqual(["-1.000"]);
  });
});

describe("attachments (BG-24)", () => {
  const bytes = new Uint8Array(1024).map((_, i) => i % 256);
  const base64 = Buffer.from(bytes).toString("base64");

  const ubl = (reference: string) => readEInvoiceDocument(`<Invoice><AdditionalDocumentReference>${reference}</AdditionalDocumentReference></Invoice>`);
  const embedded = (content: string) =>
    `<ID>A1</ID><Attachment><EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="Nachweis.pdf">${content}</EmbeddedDocumentBinaryObject></Attachment>`;

  it("delivers the content byte for byte, also with line breaks in the Base64", () => {
    const [attachment] = ubl(embedded(base64.replace(/.{76}/g, "$&\r\n"))).attachments;
    expect(attachment).toEqual({ id: "A1", filename: "Nachweis.pdf", mimeType: "application/pdf", content: bytes });
  });

  it("reads description and content of a CII attachment", () => {
    expect(readEInvoiceDocument(fixture("document/cii-all-terms.xml")).attachments).toEqual([
      {
        id: "BT-122",
        description: "BT-123",
        uri: "BT-124",
        filename: "BT-125.csv",
        mimeType: "text/csv",
        content: new TextEncoder().encode("BT-125"),
      },
    ]);
  });

  it("gives no content for text that is no Base64, and keeps the text", () => {
    const document = ubl(embedded("kein Base64!"));
    expect(document.attachments[0]).toEqual({ id: "A1", filename: "Nachweis.pdf", mimeType: "application/pdf" });
    expect(valuesAt(document, "BT-125")).toEqual(["kein Base64!"]);
  });

  it("Angriff: does not fetch an external address", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const [attachment] = ubl("<ID>A2</ID><Attachment><ExternalReference><URI>http://169.254.169.254/latest</URI></ExternalReference></Attachment>").attachments;
    expect(attachment).toEqual({ id: "A2", uri: "http://169.254.169.254/latest" });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });
});

describe("files", () => {
  const xml = "<Invoice><Note>ohne Nummer</Note></Invoice>";

  it("hands over the XML of a PDF that readEInvoice cannot read", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    await doc.attach(Buffer.from(xml), "factur-x.xml", { mimeType: "text/xml" });
    const file = { bytes: await doc.save(), mimeType: "application/pdf", filename: "rechnung.pdf" };
    await expect(readEInvoice(file)).rejects.toThrow(EInvoiceParseError);
    expect(await readEInvoiceXml(file)).toEqual({ xml, source: "zugferd" });
  });

  it("decodes an XML file and returns null for other files", async () => {
    const bytes = new TextEncoder().encode(xml);
    expect(await readEInvoiceXml({ bytes, mimeType: "application/xml", filename: "rechnung.xml" })).toEqual({ xml, source: "xrechnung" });
    expect(await readEInvoiceXml({ bytes, mimeType: "image/png", filename: "bild.png" })).toBeNull();
  });
});

describe("Angriff: XML from outside", () => {
  const refused = (xml: string) => () => readEInvoiceDocument(xml);

  it.each([
    ['<!DOCTYPE Invoice [ <!ENTITY f "x"> ]><Invoice><ID>&f;</ID></Invoice>'],
    ['<?pi "?><!DOCTYPE Invoice [ <!ENTITY f "x"> ]><?x "?><Invoice/>'],
    ['<Invoice><!DOCTYPE Invoice [ <!ENTITY f "x"> ]><ID>&f;</ID></Invoice>'],
  ])("refuses the DOCTYPE in %s", (xml) => {
    expect(refused(xml)).toThrow(/DOCTYPE/);
  });

  it("refuses a foreign encoding in a file", async () => {
    const bytes = new TextEncoder().encode('<?xml version="1.0" encoding="UTF-7"?><Invoice/>');
    await expect(readEInvoiceXml({ bytes, mimeType: "application/xml", filename: "a.xml" })).rejects.toThrow(/Unsupported XML encoding/);
  });

  it.each(["", "<html/>", "<Invoice><ID></Invoice>", `${"<Invoice>"}${"<a>".repeat(10_000)}${"</a>".repeat(10_000)}</Invoice>`])(
    "refuses %#: empty, foreign, broken or too deeply nested XML",
    (xml) => {
      expect(refused(xml)).toThrow(EInvoiceParseError);
    },
  );

  it.each(["constructor", "__proto__", "toString", "valueOf", "hasOwnProperty"])("takes no term from the prototype for <%s>", (name) => {
    const xml = `<Invoice><${name}><ID>1</ID></${name}><PartyTaxScheme/><AccountingSupplierParty><${name}/></AccountingSupplierParty></Invoice>`;
    const cii = `<CrossIndustryInvoice><SupplyChainTradeTransaction><ApplicableHeaderTradeAgreement><SellerTradeParty><SpecifiedTaxRegistration><ID schemeID="${name}">1</ID></SpecifiedTaxRegistration></SellerTradeParty></ApplicableHeaderTradeAgreement></SupplyChainTradeTransaction></CrossIndustryInvoice>`;
    for (const input of [xml, cii]) {
      // The parser refuses some of these names; those it lets through get no term
      let document: EInvoiceDocument;
      try {
        document = readEInvoiceDocument(input);
      } catch (error) {
        expect(error).toBeInstanceOf(EInvoiceParseError);
        continue;
      }
      expect(all(document).filter((element) => element.name === name && element.term)).toEqual([]);
      expect(all(document).filter((element) => element.name === "ID" && element.term)).toEqual([]);
    }
  });

  it("reads a document of 20,000 lines and references in a few seconds", () => {
    const line = "<InvoiceLine><ID>1</ID><Item><Name>x</Name></Item></InvoiceLine><AdditionalDocumentReference><ID>a</ID></AdditionalDocumentReference>";
    const start = performance.now();
    const document = readEInvoiceDocument(`<Invoice>${line.repeat(20_000)}</Invoice>`);
    expect(document.attachments).toHaveLength(20_000);
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

const cii = (content: string) =>
  readEInvoiceDocument(`<CrossIndustryInvoice><SupplyChainTradeTransaction>${content}</SupplyChainTradeTransaction></CrossIndustryInvoice>`);
const ciiAgreement = (content: string) => cii(`<ApplicableHeaderTradeAgreement>${content}</ApplicableHeaderTradeAgreement>`);

/** The terms of the elements that have one, as "name term" */
const terms = (document: EInvoiceDocument) => all(document).flatMap((element) => (element.term ? [`${element.name} ${element.term}`] : []));

describe("spellings and variants the CEN rules allow", () => {
  it.each([
    ["130", "BT-18"],
    ["50", "BT-17"],
  ])("keeps the attachment of a CII reference with TypeCode %s", (type, term) => {
    const document = ciiAgreement(
      `<AdditionalReferencedDocument><IssuerAssignedID>R1</IssuerAssignedID><TypeCode>${type}</TypeCode><AttachmentBinaryObject filename="a.txt">aGk=</AttachmentBinaryObject></AdditionalReferencedDocument>`,
    );
    expect(document.attachments).toEqual([{ id: "R1", filename: "a.txt", content: new TextEncoder().encode("hi") }]);
    expect(valuesAt(document, term)).toEqual(["R1"]);
  });

  it.each([
    ["Invoice", "130", "BT-18"],
    ["CreditNote", "50", "BT-11"],
  ])("keeps the attachment of a reference in a UBL %s with DocumentTypeCode %s", (root, type, term) => {
    const document = readEInvoiceDocument(
      `<${root}><AdditionalDocumentReference><ID>R1</ID><DocumentTypeCode>${type}</DocumentTypeCode><Attachment><EmbeddedDocumentBinaryObject>aGk=</EmbeddedDocumentBinaryObject></Attachment></AdditionalDocumentReference></${root}>`,
    );
    expect(document.attachments).toEqual([{ id: "R1", content: new TextEncoder().encode("hi") }]);
    expect(valuesAt(document, term)).toEqual(["R1"]);
  });

  // BR-52 (CEN EN16931-CII-model.sch) asks every additional reference for BT-122, not only TypeCode 916
  it("names the reference of a CII supporting document without TypeCode BT-122", () => {
    expect(valuesAt(ciiAgreement("<AdditionalReferencedDocument><IssuerAssignedID>A</IssuerAssignedID></AdditionalReferencedDocument>"), "BT-122")).toEqual([
      "A",
    ]);
  });

  // xs:boolean allows 0 and 1; used in the CEN example ubl-tc434-example2.xml
  it.each([
    ["0", "BG-20", "BT-92"],
    ["1", "BG-21", "BT-99"],
  ])("reads ChargeIndicator %s", (indicator, group, amount) => {
    const ubl = readEInvoiceDocument(`<Invoice><AllowanceCharge><ChargeIndicator>${indicator}</ChargeIndicator><Amount>1</Amount></AllowanceCharge></Invoice>`);
    expect(terms(ubl)).toEqual([`AllowanceCharge ${group}`, `Amount ${amount}`]);
    const inCii = cii(
      `<ApplicableHeaderTradeSettlement><SpecifiedTradeAllowanceCharge><ChargeIndicator><Indicator>${indicator}</Indicator></ChargeIndicator><ActualAmount>1</ActualAmount></SpecifiedTradeAllowanceCharge></ApplicableHeaderTradeSettlement>`,
    );
    expect(terms(inCii)).toEqual([`SpecifiedTradeAllowanceCharge ${group}`, `ActualAmount ${amount}`]);
  });

  // BR-CO-09 (CEN): normalize-space(upper-case(cbc:ID)) = 'VAT'
  it("reads the tax scheme VAT in any case, and gives a company ID without scheme no term", () => {
    const party = (scheme: string) => `<Party><PartyTaxScheme><CompanyID>DE1</CompanyID>${scheme}</PartyTaxScheme></Party>`;
    const seller = (scheme: string) => readEInvoiceDocument(`<Invoice><AccountingSupplierParty>${party(scheme)}</AccountingSupplierParty></Invoice>`);
    expect(valuesAt(seller("<TaxScheme><ID>vat</ID></TaxScheme>"), "BT-31")).toEqual(["DE1"]);
    expect(valuesAt(seller(""), "BT-32")).toEqual([]);
  });

  it("reads the creditor identifier with schemeID sepa", () => {
    const document = readEInvoiceDocument(
      '<Invoice><PayeeParty><PartyIdentification><ID schemeID="sepa">DE98</ID></PartyIdentification></PayeeParty></Invoice>',
    );
    expect(valuesAt(document, "BT-90")).toEqual(["DE98"]);
  });

  // BR-56 (CEN): the tax representative's VAT identifier has schemeID VA
  it("takes only the VAT identifier of the tax representative as BT-63", () => {
    const registration = (scheme: string) => `<SpecifiedTaxRegistration><ID schemeID="${scheme}">${scheme}1</ID></SpecifiedTaxRegistration>`;
    const document = ciiAgreement(`<SellerTaxRepresentativeTradeParty>${registration("FC")}${registration("VA")}</SellerTaxRepresentativeTradeParty>`);
    expect(valuesAt(document, "BT-63")).toEqual(["VA1"]);
  });

  it("names the sub lines of the XRechnung extension BG-DEX-01", () => {
    const document = readEInvoiceDocument("<Invoice><InvoiceLine><ID>1</ID><SubInvoiceLine><ID>1.1</ID></SubInvoiceLine></InvoiceLine></Invoice>");
    expect(terms(document)).toEqual(["InvoiceLine BG-25", "ID BT-126", "SubInvoiceLine BG-DEX-01", "ID BT-126"]);
  });
});

// cii-xr.xsl: BT-46, BT-60 and BT-71 are the ID only without a GlobalID with schemeID, which is the identifier then
describe("CII identifiers beside a GlobalID", () => {
  const ids = '<ID>intern</ID><GlobalID schemeID="0088">4000001123452</GlobalID>';
  it.each([
    ["ApplicableHeaderTradeAgreement", "BuyerTradeParty", "BT-46"],
    ["ApplicableHeaderTradeDelivery", "ShipToTradeParty", "BT-71"],
    ["ApplicableHeaderTradeSettlement", "PayeeTradeParty", "BT-60"],
  ])("names only the GlobalID of %s/%s %s", (part, party, term) => {
    expect(valuesAt(cii(`<${part}><${party}>${ids}</${party}></${part}>`), term)).toEqual(["4000001123452"]);
    expect(valuesAt(cii(`<${part}><${party}><ID>intern</ID></${party}></${part}>`), term)).toEqual(["intern"]);
  });
});

// BG-DEX-02 to BG-DEX-08 as ubl-invoice-xr.xsl names the groups below a sub line
it("names the groups of a sub line of the XRechnung extension", () => {
  const allowance = (indicator: string) => `<AllowanceCharge><ChargeIndicator>${indicator}</ChargeIndicator></AllowanceCharge>`;
  const item = "<Item><ClassifiedTaxCategory/><AdditionalItemProperty/></Item>";
  const sub = `<SubInvoiceLine>${allowance("false")}${allowance("true")}<InvoicePeriod/>${item}<Price/></SubInvoiceLine>`;
  const document = readEInvoiceDocument(`<Invoice><InvoiceLine>${sub}</InvoiceLine></Invoice>`);
  expect(all(document).flatMap((element) => element.term?.match(/^BG-DEX-\d+$/)?.[0] ?? [])).toEqual(
    ["01", "03", "04", "05", "02", "06", "08", "07"].map((number) => `BG-DEX-${number}`),
  );
});

describe("which of the two tax totals is which", () => {
  const sums = (codes: string, amount: string) =>
    cii(
      `<ApplicableHeaderTradeSettlement>${codes}<SpecifiedTradeSettlementHeaderMonetarySummation>${amount}</SpecifiedTradeSettlementHeaderMonetarySummation></ApplicableHeaderTradeSettlement>`,
    );
  const euro = '<TaxTotalAmount currencyID="EUR">19.00</TaxTotalAmount>';

  it("takes BT-110 when the accounting currency is the invoice currency", () => {
    const ubl = readEInvoiceDocument(
      '<Invoice><DocumentCurrencyCode>EUR</DocumentCurrencyCode><TaxCurrencyCode>EUR</TaxCurrencyCode><TaxTotal><TaxAmount currencyID="EUR">19.00</TaxAmount></TaxTotal></Invoice>',
    );
    expect(valuesAt(ubl, "BT-110")).toEqual(["19.00"]);
    expect(valuesAt(sums("<TaxCurrencyCode>EUR</TaxCurrencyCode><InvoiceCurrencyCode>EUR</InvoiceCurrencyCode>", euro), "BT-110")).toEqual(["19.00"]);
  });

  it("takes BT-110 for an amount without currency and no accounting currency", () => {
    expect(valuesAt(sums("<InvoiceCurrencyCode>EUR</InvoiceCurrencyCode>", "<TaxTotalAmount>19.00</TaxTotalAmount>"), "BT-110")).toEqual(["19.00"]);
  });
});

describe("references that are no supporting document", () => {
  it.each([
    ["130", "BT-18"],
    ["50", "BT-17"],
  ])("keeps the external address of a CII reference with TypeCode %s", (type, term) => {
    const document = ciiAgreement(
      `<AdditionalReferencedDocument><IssuerAssignedID>R1</IssuerAssignedID><URIID>https://example.com/a</URIID><TypeCode>${type}</TypeCode></AdditionalReferencedDocument>`,
    );
    expect(document.attachments).toEqual([{ id: "R1", uri: "https://example.com/a" }]);
    expect(valuesAt(document, term)).toEqual(["R1"]);
  });

  it("reads DocumentTypeCode 50 as the project only in a credit note", () => {
    const xml = "<Invoice><AdditionalDocumentReference><ID>R1</ID><DocumentTypeCode>50</DocumentTypeCode></AdditionalDocumentReference></Invoice>";
    expect(valuesAt(readEInvoiceDocument(xml), "BT-122")).toEqual(["R1"]);
  });
});

it("names attributeTerms only for attributes that are there, and reads BT-48 with schemeID VAT", () => {
  const quantity = readEInvoiceDocument("<Invoice><InvoiceLine><InvoicedQuantity>2</InvoicedQuantity></InvoiceLine></Invoice>");
  expect(all(quantity).map((element) => element.attributeTerms)).toEqual([undefined, undefined, undefined]);
  const registration = '<SpecifiedTaxRegistration><ID schemeID="VAT">DE1</ID></SpecifiedTaxRegistration>';
  expect(valuesAt(ciiAgreement(`<BuyerTradeParty>${registration}</BuyerTradeParty>`), "BT-48")).toEqual(["DE1"]);
});

// cii-xr.xsl: a GlobalID without schemeID is no identifier, the ID stays BT-46
it("keeps the CII ID beside a GlobalID without schemeID", () => {
  const document = ciiAgreement("<BuyerTradeParty><ID>intern</ID><GlobalID>4000001123452</GlobalID></BuyerTradeParty>");
  expect(valuesAt(document, "BT-46")).toEqual(["intern"]);
});
