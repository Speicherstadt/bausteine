import { deflateSync } from "node:zlib";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { invoice } from "../test-fixtures/invoice.ts";
import { COUNTRY_CODES, ciiXml, embedFacturX, extractFacturXXml, type Invoice, OBJECT_SCHEME_CODES, parseEInvoiceXml, readEInvoice, ublXml } from "./index.ts";
import { MAX_EMBEDDED_BYTES } from "./pdf-attachment.ts";

const withPayee = { ...invoice, "cac:PayeeParty": { "cac:PartyName": { "cbc:Name": "Factor & Partner" } } };

it("keeps the separate payee between buyer and payment means in UBL (BG-10)", () => {
  const xml = ublXml(withPayee).replace(/>\s+</g, "><");
  expect(xml).toContain(
    "</cac:AccountingCustomerParty><cac:PayeeParty><cac:PartyName><cbc:Name>Factor &amp; Partner</cbc:Name></cac:PartyName></cac:PayeeParty><cac:PaymentMeans>",
  );
  expect(xml).toContain("<cbc:RegistrationName>Muster &amp; Söhne GmbH</cbc:RegistrationName>");
  expect(ublXml(invoice)).not.toContain("cac:PayeeParty");
});

it.each(["xrechnung", "factur-x"] as const)("keeps the separate payee in CII settlement for %s (BG-10)", (profile) => {
  const xml = ciiXml(withPayee, profile).replace(/>\s+</g, "><");
  expect(xml).toContain(
    "</ram:InvoiceCurrencyCode><ram:PayeeTradeParty><ram:Name>Factor &amp; Partner</ram:Name></ram:PayeeTradeParty><ram:SpecifiedTradeSettlementPaymentMeans>",
  );
  expect(xml).toContain("<ram:SellerTradeParty>");
  expect(xml).toContain("<ram:Name>Muster &amp; Söhne GmbH</ram:Name>");
  expect(ciiXml(invoice, profile)).not.toContain("ram:PayeeTradeParty");
});

const payeeWriters = [
  ["UBL", ublXml],
  ["XRechnung CII", (data: Invoice) => ciiXml(data, "xrechnung")],
  ["Factur-X", (data: Invoice) => ciiXml(data, "factur-x")],
] as const;

it.each(payeeWriters)("treats an undefined payee as omitted in %s", (_format, write) => {
  expect(write({ ...invoice, "cac:PayeeParty": undefined })).toBe(write(invoice));
});

it.each(payeeWriters)("rejects a declared payee without BT-59 in %s", (_format, write) => {
  for (const name of ["", " \t "]) {
    const data = { ...invoice, "cac:PayeeParty": { "cac:PartyName": { "cbc:Name": name } } };
    expect(() => write(data)).toThrow("BT-59");
  }
});

it.each(payeeWriters)("rejects a payee that is the seller in %s (BR-17)", (_format, write) => {
  const seller = invoice["cac:AccountingSupplierParty"]["cac:Party"]["cac:PartyLegalEntity"]["cbc:RegistrationName"];
  const data = { ...invoice, "cac:PayeeParty": { "cac:PartyName": { "cbc:Name": seller } } };
  expect(() => write(data)).toThrow("BR-17");
});

/** Well-formed tree check: every opened element is closed in reverse order; returns the root name */
function rootOf(xml: string): string {
  expect(xml.startsWith('<?xml version="1.0" encoding="utf-8"?>\n')).toBe(true);
  const stack: string[] = [];
  let root = "";
  for (const [, closing, name, selfClosing] of xml.matchAll(/<(\/?)([\w:]+)[^>]*?(\/?)>/g)) {
    if (closing) expect(stack.pop()).toBe(name);
    else if (!selfClosing) stack.push(name ?? "");
    root ||= name ?? "";
  }
  expect(stack).toEqual([]);
  return root;
}

describe("ciiXml", () => {
  it("XRechnung: root, profile, and invoice fields", () => {
    const xml = ciiXml(invoice, "xrechnung");
    expect(rootOf(xml)).toBe("rsm:CrossIndustryInvoice");
    expect(xml).toContain("<ram:ID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</ram:ID>"); // BT-24
    expect(xml).toContain("<ram:ID>RE-2026-0001</ram:ID>"); // BT-1
    expect(xml).toContain('<udt:DateTimeString format="102">20261130</udt:DateTimeString>'); // BT-2
    expect(xml).toContain("<ram:BuyerReference>04011000-12345-34</ram:BuyerReference>"); // BT-10
    expect(xml).toContain('<ram:ID schemeID="VA">DE123456789</ram:ID>'); // BT-31
    expect(xml).toContain('<ram:BilledQuantity unitCode="HUR">2</ram:BilledQuantity>'); // BT-129, BT-130
    expect(xml).toContain("<ram:IBANID>DE02120300000000202051</ram:IBANID>"); // BT-84
    expect(xml).toContain("<ram:DuePayableAmount>119.00</ram:DuePayableAmount>"); // BT-115
    expect(xml).toContain("<ram:Name>Muster &amp; Söhne GmbH</ram:Name>");
    expect(xml).toContain("<ram:Name>Beratung &lt;vor Ort&gt;</ram:Name>");
  });

  it("Factur-X: EN 16931 profile", () => {
    expect(ciiXml(invoice, "factur-x")).toContain("<ram:ID>urn:cen.eu:en16931:2017</ram:ID>");
  });
});

describe("ublXml", () => {
  it("invoice: root Invoice with XRechnung CustomizationID", () => {
    const xml = ublXml(invoice);
    expect(rootOf(xml)).toBe("Invoice");
    expect(xml).toContain('xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"');
    expect(xml).toContain("<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>");
    expect(xml).toContain("<cbc:ID>RE-2026-0001</cbc:ID>");
    expect(xml).toContain('<cbc:InvoicedQuantity unitCode="HUR">2</cbc:InvoicedQuantity>');
    expect(xml).toContain('<cbc:PayableAmount currencyID="EUR">119.00</cbc:PayableAmount>');
    expect(xml.indexOf("<cbc:ID>RE-2026-0001</cbc:ID>")).toBeLessThan(xml.indexOf("<cbc:IssueDate>"));
  });

  it("credit note (381): root CreditNote without DueDate", () => {
    const xml = ublXml({ ...invoice, "cbc:InvoiceTypeCode": "381" });
    expect(rootOf(xml)).toBe("CreditNote");
    expect(xml).toContain("<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>");
    expect(xml).toContain('<cbc:CreditedQuantity unitCode="HUR">2</cbc:CreditedQuantity>');
    expect(xml).not.toContain("DueDate");
  });
});

/** Two additional supporting documents (BG-24) as an app builds them from attachments */
const withAttachments: Invoice = {
  ...invoice,
  "cac:OrderReference": { "cbc:ID": "PO-77" },
  "cac:AdditionalDocumentReference": [
    {
      "cbc:ID": "Anlage-1",
      "cbc:DocumentDescription": "Stundennachweis",
      "cac:Attachment": {
        "cbc:EmbeddedDocumentBinaryObject": "JVBERi0xLjQK",
        "cbc:EmbeddedDocumentBinaryObject@mimeCode": "application/pdf",
        "cbc:EmbeddedDocumentBinaryObject@filename": "Stundennachweis RE-2026-0001.pdf",
      },
    },
    {
      "cbc:ID": "Anlage-2",
      "cac:Attachment": {
        "cbc:EmbeddedDocumentBinaryObject": "SGFsbG8=",
        "cbc:EmbeddedDocumentBinaryObject@mimeCode": "text/csv",
        "cbc:EmbeddedDocumentBinaryObject@filename": "liste.csv",
      },
    },
  ],
};

describe("additional supporting documents (BG-24)", () => {
  it("CII: AdditionalReferencedDocument with TypeCode 916 after order reference (EN 16931-3-3)", () => {
    const xml = ciiXml(withAttachments, "xrechnung");
    rootOf(xml);
    const flat = xml.replace(/>\s+</g, "><");
    expect(flat).toContain(
      '<ram:AdditionalReferencedDocument><ram:IssuerAssignedID>Anlage-1</ram:IssuerAssignedID><ram:TypeCode>916</ram:TypeCode><ram:Name>Stundennachweis</ram:Name><ram:AttachmentBinaryObject mimeCode="application/pdf" filename="Stundennachweis RE-2026-0001.pdf">JVBERi0xLjQK</ram:AttachmentBinaryObject></ram:AdditionalReferencedDocument>',
    );
    expect(flat).toContain(
      '<ram:AdditionalReferencedDocument><ram:IssuerAssignedID>Anlage-2</ram:IssuerAssignedID><ram:TypeCode>916</ram:TypeCode><ram:AttachmentBinaryObject mimeCode="text/csv" filename="liste.csv">SGFsbG8=</ram:AttachmentBinaryObject></ram:AdditionalReferencedDocument>',
    );
    expect(flat.indexOf("<ram:BuyerOrderReferencedDocument>")).toBeLessThan(flat.indexOf("<ram:AdditionalReferencedDocument>"));
    expect(flat.indexOf("</ram:AdditionalReferencedDocument></ram:ApplicableHeaderTradeAgreement>")).toBeGreaterThan(0);
  });

  it("UBL: AdditionalDocumentReference between order reference and seller (EN 16931-3-2)", () => {
    const flat = ublXml(withAttachments).replace(/>\s+</g, "><");
    expect(flat).toContain(
      '<cac:AdditionalDocumentReference><cbc:ID>Anlage-1</cbc:ID><cbc:DocumentDescription>Stundennachweis</cbc:DocumentDescription><cac:Attachment><cbc:EmbeddedDocumentBinaryObject mimeCode="application/pdf" filename="Stundennachweis RE-2026-0001.pdf">JVBERi0xLjQK</cbc:EmbeddedDocumentBinaryObject></cac:Attachment></cac:AdditionalDocumentReference>',
    );
    expect(flat.indexOf("<cac:OrderReference>")).toBeLessThan(flat.indexOf("<cac:AdditionalDocumentReference>"));
    expect(flat.indexOf("</cac:AdditionalDocumentReference><cac:AccountingSupplierParty>")).toBeGreaterThan(0);
  });

  it("produces byte-identical XML when no attachments are present", () => {
    expect(ciiXml({ ...invoice, "cac:AdditionalDocumentReference": [] }, "xrechnung")).toBe(ciiXml(invoice, "xrechnung"));
    expect(ublXml({ ...invoice, "cac:AdditionalDocumentReference": [] })).toBe(ublXml(invoice));
  });

  it("still parses an invoice with supporting documents", async () => {
    for (const xml of [ciiXml(withAttachments, "xrechnung"), ublXml(withAttachments)]) {
      const read = await readEInvoice({ bytes: new TextEncoder().encode(xml), mimeType: "application/xml", filename: "rechnung.xml" });
      expect(read!.invoice.number).toBe("RE-2026-0001");
    }
  });
});

/** Minimal PDF with XMP containing an empty extension schemas bag, as embedFacturX expects from a PDF/A-3b */
async function pdfWithXmp(): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]);
  const xmp = [
    '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">',
    '<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/">',
    "<pdfaExtension:schemas><rdf:Bag></rdf:Bag></pdfaExtension:schemas>",
    "</rdf:Description></rdf:RDF></x:xmpmeta>",
  ].join("");
  const stream = pdf.context.stream(new TextEncoder().encode(xmp), { Type: "Metadata", Subtype: "XML" });
  pdf.catalog.set(PDFName.of("Metadata"), pdf.context.register(stream));
  return pdf.save();
}

/** Just enough PDF for extractFacturXXml: the attachment stream, `eol` before endstream, its length in object `lengthObject` after it */
function pdfWithIndirectLength(lengthObject: number, body: Uint8Array, filter: string, eol = "\n"): Buffer {
  const head = `%PDF-1.7\n5 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fxml${filter} /Length ${lengthObject} 0 R >>\nstream\n`;
  const tail = `${eol}endstream\nendobj\n${lengthObject} 0 obj\n${body.length}\nendobj\n%%EOF\n`;
  return Buffer.concat([Buffer.from(head, "latin1"), body, Buffer.from(tail, "latin1")]);
}

describe("Factur-X in PDF", () => {
  it("does not request DisplayDocTitle on a PDF without document title", async () => {
    const pdf = await embedFacturX(await pdfWithXmp(), ciiXml(invoice, "factur-x"), invoice["cbc:IssueDate"]);
    const doc = await PDFDocument.load(pdf, { updateMetadata: false });
    expect(doc.catalog.getViewerPreferences()?.getDisplayDocTitle()).not.toBe(true);
  });

  it("embeds CII and extracts it unchanged", async () => {
    const xml = ciiXml(invoice, "factur-x");
    const pdf = await embedFacturX(await pdfWithXmp(), xml, invoice["cbc:IssueDate"]);
    expect(extractFacturXXml(pdf)).toBe(xml);
    const text = Buffer.from(pdf).toString("latin1");
    expect(text).toContain("<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>");
    expect(text).toContain("/AFRelationship /Alternative");
  });

  it("produces the exact same PDF for identical inputs", async () => {
    const visual = await pdfWithXmp();
    const xml = ciiXml(invoice, "factur-x");
    expect(await embedFacturX(visual, xml, "2026-11-30")).toEqual(await embedFacturX(visual, xml, "2026-11-30"));
  });

  // A PDF writer may give the stream length as an indirect object written after the stream (ISO 32000-1, 7.3.10, example 3)
  it.each([7, 12, 123])("extracts up to endstream when the length is an indirect object (/Length %i 0 R)", (object) => {
    const xml = ciiXml(invoice, "factur-x");
    expect(extractFacturXXml(pdfWithIndirectLength(object, new TextEncoder().encode(xml), ""))).toBe(xml);
    expect(extractFacturXXml(pdfWithIndirectLength(object, deflateSync(xml), " /Filter /FlateDecode"))).toBe(xml);
  });

  // Only the one end-of-line marker before endstream is not part of the data (ISO 32000-1, 7.3.8.1)
  it.each(["\n", "\r\n", "\r"])("keeps the XML's own trailing newline without a direct length (EOL %j)", (eol) => {
    const xml = `${ciiXml(invoice, "factur-x")}\n`;
    expect(extractFacturXXml(pdfWithIndirectLength(12, new TextEncoder().encode(xml), "", eol))).toBe(xml);
  });

  it("returns null when endstream is missing and the length is indirect", () => {
    const pdf = pdfWithIndirectLength(12, new TextEncoder().encode(ciiXml(invoice, "factur-x")), "");
    expect(extractFacturXXml(pdf.subarray(0, pdf.indexOf("endstream")))).toBeNull();
  });

  it.each([
    ["the next object", "endobj\n"],
    ["a cross-reference table and an incremental update", "endobj\nxref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 14 >>\nstartxref\n9\n%%EOF\n"],
    ["a comment", "endobj\n% comment\n"],
    ["no endobj either", ""],
  ])("returns null when endstream is missing and %s follows, even if a later object has one", (_what, between) => {
    const length = "12 0 obj\n9999\nendobj\n";
    const head = `%PDF-1.7\n${length}5 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fxml /Length 12 0 R >>\nstream\n`;
    const later = "13 0 obj\n<< /Length 5 >>\nstream\nlater\nendstream\nendobj\n";
    expect(extractFacturXXml(Buffer.from(`${head}${ciiXml(invoice, "factur-x")}\n${between}${later}`))).toBeNull();
  });

  it("extracts the XML behind another attachment", async () => {
    const visual = await PDFDocument.load(await pdfWithXmp(), { updateMetadata: false });
    await visual.attach(new TextEncoder().encode("any other file"), "photo.png", { mimeType: "image/png" });
    const xml = ciiXml(invoice, "factur-x");
    const pdf = await embedFacturX(await visual.save({ useObjectStreams: false }), xml, invoice["cbc:IssueDate"]);
    const text = Buffer.from(pdf).toString("latin1");
    expect(text.indexOf("/image#2Fpng")).toBeGreaterThan(0);
    expect(text.indexOf("/image#2Fpng")).toBeLessThan(text.indexOf("/text#2Fxml"));
    expect(extractFacturXXml(pdf)).toBe(xml);
  });

  it("extracts its own XML when a ZUGFeRD PDF is attached uncompressed before it", async () => {
    const date = invoice["cbc:IssueDate"];
    const other = await embedFacturX(await pdfWithXmp(), "<other/>", date);
    const visual = await PDFDocument.load(await pdfWithXmp(), { updateMetadata: false });
    // Uncompressed and only with /Length, as pdfattach (poppler) writes it
    visual.context.register(visual.context.stream(other));
    const xml = ciiXml(invoice, "factur-x");
    expect(extractFacturXXml(await embedFacturX(await visual.save(), xml, date))).toBe(xml);
  });

  // pdfattach (poppler) writes CRLF before endstream; an end-of-line marker is not required (ISO 32000-1, 7.3.8.1)
  it.each(["\n", "\r\n", "\r", ""])("skips the data of another attachment whatever end-of-line marker stands before endstream (%j)", (eol) => {
    const xml = ciiXml(invoice, "factur-x");
    const attachment = (object: number, body: string) =>
      `${object} 0 obj\n<< /Type /EmbeddedFile /Subtype /text#2Fxml /Length ${Buffer.byteLength(body)} >>\nstream\n${body}\nendstream\nendobj\n`;
    const other = attachment(5, "<other/>");
    const before = `4 0 obj\n<< /Length ${other.length} >>\nstream\n${other}${eol}endstream\nendobj\n`;
    expect(extractFacturXXml(Buffer.from(`%PDF-1.7\n${before}${attachment(6, xml)}`))).toBe(xml);
  });

  it("extracts the XML behind another attachment with a wrong length", () => {
    const xml = ciiXml(invoice, "factur-x");
    const pdf = pdfWithIndirectLength(12, new TextEncoder().encode(xml), "").toString("latin1");
    const before = "4 0 obj\n<< /Type /EmbeddedFile /Length 99999 >>\nstream\nphoto\nendstream\nendobj\n5 0 obj";
    expect(extractFacturXXml(Buffer.from(pdf.replace("5 0 obj", before), "latin1"))).toBe(xml);
  });

  // No space between names, CRLF after "stream", no end-of-line marker before endstream: ISO 32000-1, 7.2.2 and 7.3.8.1
  it.each(["", "/Filter/FlateDecode"])("reads the direct length and the compact form of other PDF writers (%s)", (filter) => {
    const xml = `${ciiXml(invoice, "factur-x")}\n`;
    const body = filter ? deflateSync(xml) : Buffer.from(xml);
    const head = `%PDF-1.7\r\n5 0 obj\r\n<</Type/EmbeddedFile/Subtype/text#2Fxml${filter}/Length ${body.length}>>stream\r\n`;
    expect(extractFacturXXml(Buffer.concat([Buffer.from(head), body, Buffer.from("endstream\r\nendobj\r\n")]))).toBe(xml);
  });

  it("takes the first of two text/xml attachments", () => {
    const first = pdfWithIndirectLength(12, new TextEncoder().encode("<first/>"), "");
    const second = pdfWithIndirectLength(13, new TextEncoder().encode("<second/>"), "");
    expect(extractFacturXXml(Buffer.concat([first, second]))).toBe("<first/>");
  });

  it("Angriff: inflates the attachment only up to the size limit", () => {
    const bomb = deflateSync(`<a>${" ".repeat(MAX_EMBEDDED_BYTES)}</a>`);
    expect(extractFacturXXml(pdfWithIndirectLength(12, bomb, " /Filter /FlateDecode"))).toBeNull();
  });

  // pdfattach (poppler) starts its update right behind %%EOF, without an end-of-line marker
  it("finds the attachment when its object starts right behind %%EOF", () => {
    const xml = ciiXml(invoice, "factur-x");
    const pdf = pdfWithIndirectLength(12, new TextEncoder().encode(xml), "").toString("latin1");
    const before = "4 0 obj\n<< /Length 5 >>\nendobj\n%%EOF5 0 obj";
    expect(extractFacturXXml(Buffer.from(pdf.replace("5 0 obj", before), "latin1"))).toBe(xml);
  });

  it("reads only the attachment's own dictionary, not that of an object before it", () => {
    const xml = ciiXml(invoice, "factur-x");
    const pdf = pdfWithIndirectLength(12, new TextEncoder().encode(xml), "").toString("latin1");
    const before = "4 0 obj\n<< /Type /EmbeddedFile /Length 5 >>\nendobj\n5 0 obj";
    expect(extractFacturXXml(Buffer.from(pdf.replace("5 0 obj", before), "latin1"))).toBe(xml);
  });

  // The entries of a dictionary have no order (ISO 32000-1, 7.3.7)
  it("extracts the XML whatever the order of the stream dictionary", () => {
    const xml = ciiXml(invoice, "factur-x");
    const pdf = pdfWithIndirectLength(12, deflateSync(xml), "").toString("latin1");
    const reordered = pdf.replace("/Type /EmbeddedFile /Subtype /text#2Fxml", "/Filter /FlateDecode /Subtype /text#2Fxml /Type /EmbeddedFile");
    expect(reordered).not.toBe(pdf);
    expect(extractFacturXXml(Buffer.from(reordered, "latin1"))).toBe(xml);
  });

  it("rejects a PDF without XMP; returns null without attachment", async () => {
    const plain = await (await PDFDocument.create()).save();
    await expect(embedFacturX(plain, "<x/>", "2026-11-30")).rejects.toThrow("Invoice PDF has no XMP metadata");
    expect(extractFacturXXml(plain)).toBeNull();
  });
});

describe("round-trip own invoice", () => {
  const expected = {
    number: "RE-2026-0001",
    issueDate: "2026-11-30",
    currency: "EUR",
    buyerReference: "04011000-12345-34",
    seller: { name: "Muster & Söhne GmbH", vatId: "DE123456789", street: "Speicherstadt 1", postalCode: "20457", city: "Hamburg", country: "DE" },
    buyer: { name: "Kunde AG", vatId: undefined },
    taxes: [{ rate: 1900, category: "S", base: 10000, tax: 1900 }],
    net: 10000,
    tax: 1900,
    gross: 11900,
    duePayable: 11900,
    lines: [{ description: "Beratung <vor Ort>", quantity: 2000, unitCode: "HUR", net: 10000, taxRate: 1900 }],
  };

  it.each([
    { name: "XRechnung CII", xml: () => ciiXml(invoice, "xrechnung"), syntax: "cii" },
    { name: "XRechnung UBL", xml: () => ublXml(invoice), syntax: "ubl" },
  ])("$name", async ({ xml, syntax }) => {
    const read = await readEInvoice({ bytes: new TextEncoder().encode(xml()), mimeType: "application/xml", filename: "rechnung.xml" });
    expect(read).toMatchObject({ source: "xrechnung", invoice: { ...expected, syntax, typeCode: "380", isCreditNote: false, dueDate: "2026-12-14" } });
    expect(read!.invoice.iban).toBe("DE02120300000000202051");
  });

  it("ZUGFeRD from PDF", async () => {
    const pdf = await embedFacturX(await pdfWithXmp(), ciiXml(invoice, "factur-x"), invoice["cbc:IssueDate"]);
    const read = await readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "rechnung.pdf" });
    expect(read).toMatchObject({ source: "zugferd", invoice: { ...expected, syntax: "cii" } });
  });

  it.each([
    { name: "CII", toXml: (i: Invoice) => ciiXml(i, "xrechnung") },
    { name: "UBL", toXml: (i: Invoice) => ublXml(i) },
  ])("purchase order (BT-13) and sales order (BT-14) in $name", ({ toXml }) => {
    const both = parseEInvoiceXml(toXml({ ...invoice, "cac:OrderReference": { "cbc:ID": "PO-4711", "cbc:SalesOrderID": "AB-99" } }));
    expect(both).toMatchObject({ buyerOrderReference: "PO-4711", sellerOrderReference: "AB-99" });
    const sellerOnly = parseEInvoiceXml(toXml({ ...invoice, "cac:OrderReference": { "cbc:ID": "NA", "cbc:SalesOrderID": "AB-99" } }));
    expect(sellerOnly.buyerOrderReference).toBeUndefined();
    expect(sellerOnly.sellerOrderReference).toBe("AB-99");
  });

  it.each([
    { name: "XRechnung CII", toXml: (i: Invoice) => ciiXml(i, "xrechnung") },
    { name: "Factur-X CII", toXml: (i: Invoice) => ciiXml(i, "factur-x") },
    { name: "UBL invoice", toXml: (i: Invoice) => ublXml(i) },
    { name: "UBL credit note", toXml: (i: Invoice) => ublXml({ ...i, "cbc:InvoiceTypeCode": "381" }) },
  ])("despatch advice reference (BT-16) in $name", ({ toXml }) => {
    const written = parseEInvoiceXml(toXml({ ...invoice, "cac:DespatchDocumentReference": { "cbc:ID": "LS-2026-0815" } }));
    expect(written.despatchAdviceReference).toBe("LS-2026-0815");
    expect(parseEInvoiceXml(toXml(invoice)).despatchAdviceReference).toBeUndefined();
  });

  it("credit note (381) with negative amounts", async () => {
    const xml = ublXml({ ...invoice, "cbc:InvoiceTypeCode": "381" });
    const read = await readEInvoice({ bytes: new TextEncoder().encode(xml), mimeType: "application/xml", filename: "gutschrift.xml" });
    expect(read!.invoice).toMatchObject({ typeCode: "381", isCreditNote: true, net: -10000, tax: -1900, gross: -11900, duePayable: -11900 });
    expect(read!.invoice.lines[0]?.net).toBe(-10000);
  });
});

describe("code lists", () => {
  it("contains EN 16931 country codes including Kosovo and Northern Ireland", () => {
    expect(["DE", "1A", "XI"].every((code) => COUNTRY_CODES.has(code))).toBe(true);
    expect(COUNTRY_CODES.has("XX")).toBe(false);
  });

  it("contains the UNTDID 1153 schemes of BR-CL-07 for the invoiced object", () => {
    expect(OBJECT_SCHEME_CODES.size).toBe(818);
    // Metering point, vehicle licence number, phone number, mutually defined
    expect(["AVE", "ABZ", "AWV", "ZZZ"].every((code) => OBJECT_SCHEME_CODES.has(code))).toBe(true);
    // UNTDID 1001 document type codes are a different list
    expect(OBJECT_SCHEME_CODES.has("130")).toBe(false);
  });
});
