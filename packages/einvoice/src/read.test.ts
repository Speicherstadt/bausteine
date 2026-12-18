import { readFileSync } from "node:fs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFString } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { extractEmbeddedXml, MAX_EMBEDDED_ATTEMPTS, MAX_EMBEDDED_BYTES } from "./pdf-attachment.ts";
import { EInvoiceParseError, parseEInvoiceXml, tryParseEInvoiceXml } from "./read.ts";
import { readEInvoice } from "./read-pdf.ts";
import { parseDecimal } from "./read-tree.ts";

const fixture = (name: string) => readFileSync(new URL(`../test-fixtures/read/${name}`, import.meta.url), "utf8");

const DTD = '<!DOCTYPE Invoice [ <!ENTITY f "Fake Corp"> ]>';

/** UBL invoice whose seller is the entity &f;, with text before the root, in its start tag, after its start tag, or at the end */
function withEntity({ before = "", rootAttr = "", inside = "", after = "" } = {}): string {
  return fixture("ubl-default-ns.xml")
    .replace("<Invoice", `${before}<Invoice${rootAttr}`)
    .replace(/(xmlns:cbc="[^"]+">)/, `$1${inside}`)
    .replace(/<cbc:RegistrationName>[^<]+<\/cbc:RegistrationName>/, "<cbc:RegistrationName>&f;</cbc:RegistrationName>")
    .concat(after);
}

/** Rejected, or the seller the entity made of it */
function outcome(xml: string): string {
  const result = tryParseEInvoiceXml(xml);
  return result.ok ? `read, seller “${result.value.seller.name}”` : result.error;
}

async function pdfWith(attachments: { name: string; content: string }[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.addPage();
  for (const { name, content } of attachments) {
    await doc.attach(Buffer.from(content, "utf8"), name, { mimeType: "text/xml", description: "Rechnung" });
  }
  return doc.save();
}

describe("parseDecimal", () => {
  it("computes exact integer units", () => {
    expect(parseDecimal("1234.5", 2, true)).toBe(123450);
    expect(parseDecimal("-0.07", 2, true)).toBe(-7);
    expect(parseDecimal("100.000", 2, true)).toBe(10000);
    expect(parseDecimal(".5", 2, true)).toBe(50);
    expect(parseDecimal("12.3456", 2, false)).toBe(1235);
    expect(parseDecimal("-12.345", 2, false)).toBe(-1235);
    expect(parseDecimal("12.5", 3, false)).toBe(12500);
    expect(() => parseDecimal("12.345", 2, true)).toThrow(EInvoiceParseError);
    expect(() => parseDecimal("1,50", 2, true)).toThrow(EInvoiceParseError);
  });
});

describe("parseEInvoiceXml with external invoices", () => {
  it("parses CII with arbitrary namespace prefixes", () => {
    const invoice = parseEInvoiceXml(fixture("cii-prefixes.xml"));
    expect(invoice).toEqual({
      syntax: "cii",
      typeCode: "380",
      isCreditNote: false,
      number: "RE-2026/0815",
      issueDate: "2026-09-15",
      dueDate: "2026-09-29",
      currency: "EUR",
      seller: {
        name: "Netzwerk Hosting GmbH",
        vatId: "DE987654321",
        taxNumber: "143/123/45678",
        street: "Marienplatz 8",
        postalCode: "80331",
        city: "München",
        country: "DE",
        email: "billing@netzwerk-hosting.example",
        iban: "DE02120300000000202051",
      },
      buyer: { name: "Erika Mustermann", vatId: undefined },
      buyerReference: "04011000-12345-34",
      serviceFrom: "2026-08-01",
      serviceTo: "2026-08-31",
      taxes: [
        { rate: 1900, category: "S", base: 15432, tax: 2932 },
        { rate: 700, category: "S", base: 2990, tax: 209 },
      ],
      net: 18422,
      tax: 3141,
      gross: 21563,
      duePayable: 20000,
      lines: [
        { description: "Webhosting & Domain „Business“", quantity: 12500, unitCode: "MON", net: 15432, taxRate: 1900 },
        { description: "Handbuch", quantity: 1000, unitCode: "H87", net: 2990, taxRate: 700 },
      ],
      paymentReference: "RE-2026/0815 K4711",
      iban: "DE02120300000000202051",
    });
  });

  it("parses ZUGFeRD 2 BASIC WL without lines and leaves negative 380 untouched", () => {
    const invoice = parseEInvoiceXml(fixture("zugferd2-basicwl.xml"));
    expect(invoice).toMatchObject({
      typeCode: "380",
      isCreditNote: false,
      number: "4711-B",
      issueDate: "2026-10-01",
      dueDate: undefined,
      serviceFrom: undefined,
      seller: { name: "Bürobedarf Schulze e.K.", vatId: "DE111222333", postalCode: "04109" },
      taxes: [
        { rate: 1900, category: "S", base: -1000, tax: -190 },
        { rate: 0, category: "Z", base: 500, tax: 0 },
      ],
      net: -500,
      tax: -190,
      gross: -690,
      duePayable: -690,
      lines: [],
    });
  });

  it("parses ZUGFeRD 1.0 (CrossIndustryDocument)", () => {
    const invoice = parseEInvoiceXml(fixture("zugferd1-comfort.xml"));
    expect(invoice).toMatchObject({
      syntax: "cii",
      number: "471102",
      issueDate: "2013-03-05",
      dueDate: "2013-04-04",
      serviceFrom: "2013-03-05",
      serviceTo: "2013-03-05",
      seller: { name: "Lieferant GmbH", vatId: "DE123456789", taxNumber: "201/113/40209", postalCode: "80333", city: "München" },
      taxes: [
        { rate: 700, category: "S", base: 27500, tax: 1925 },
        { rate: 1900, category: "S", base: 19800, tax: 3762 },
      ],
      net: 47300,
      tax: 5687,
      gross: 52987,
      paymentReference: "2013-471102",
      iban: "DE08700901001234567890",
    });
    expect(invoice.lines).toEqual([
      { description: "Trennblätter A4", quantity: 20000, unitCode: "C62", net: 19800, taxRate: 1900 },
      { description: "Joghurt Banane", quantity: 50000, unitCode: "C62", net: 27500, taxRate: 700 },
    ]);
  });

  it("parses UBL with default namespace (Peppol, Reverse Charge)", () => {
    const invoice = parseEInvoiceXml(fixture("ubl-default-ns.xml"));
    expect(invoice).toMatchObject({
      syntax: "ubl",
      typeCode: "380",
      isCreditNote: false,
      number: "INV-77",
      issueDate: "2026-09-20",
      dueDate: "2026-10-20",
      buyerReference: "Projekt Alpha",
      serviceFrom: "2026-09-01",
      serviceTo: "2026-09-15",
      seller: { name: "CloudTools B.V.", vatId: "NL123456789B01", taxNumber: undefined, postalCode: "1015 CX", country: "NL", email: "ap@cloudtools.example" },
      buyer: { name: "Erika Mustermann", vatId: undefined },
      taxes: [{ rate: 0, category: "AE", base: 4900, tax: 0 }],
      net: 4900,
      tax: 0,
      gross: 4900,
      duePayable: 4900,
      lines: [{ description: "Team-Abo September", quantity: 1000, unitCode: "C62", net: 4900, taxRate: 0 }],
      paymentReference: "INV-77",
      iban: "NL91ABNA0417164300",
    });
  });

  it("parses UBL credit note with cbc as default namespace and negates amounts", () => {
    const invoice = parseEInvoiceXml(fixture("ubl-creditnote-cbc-default.xml"));
    expect(invoice).toMatchObject({
      syntax: "ubl",
      typeCode: "381",
      isCreditNote: true,
      number: "GS-2026-12",
      dueDate: "2026-10-12",
      seller: {
        name: "Druckerei Nord GmbH",
        vatId: "DE222333444",
        taxNumber: "60/123/45678",
        street: "Am Hafen 2",
        email: "buchhaltung@druckerei.example",
      },
      taxes: [{ rate: 1900, category: "S", base: -5000, tax: -950 }],
      net: -5000,
      tax: -950,
      gross: -5950,
      duePayable: -5950,
      lines: [{ description: "Flyer DIN A6 (Fehldruck)", quantity: 500000, unitCode: "H87", net: -5000, taxRate: 1900 }],
    });
  });

  it("rejects malformed or non-invoice XML with EInvoiceParseError", () => {
    expect(() => parseEInvoiceXml("<rsm:CrossIndustryInvoice><ram:ID>1</rsm:CrossIndustryInvoice>")).toThrow(EInvoiceParseError);
    expect(() => parseEInvoiceXml("not xml")).toThrow(EInvoiceParseError);
    expect(() => parseEInvoiceXml("<Order><ID>1</ID></Order>")).toThrow(/Unknown XML format <Order>/);
    expect(() => parseEInvoiceXml(fixture("ubl-default-ns.xml").replace("<cbc:ID>INV-77</cbc:ID>", ""))).toThrow("Missing invoice number in e-invoice");
    expect(() => parseEInvoiceXml(fixture("ubl-default-ns.xml").replace(">49.00</cbc:TaxInclusiveAmount", ">49.001</cbc:TaxInclusiveAmount"))).toThrow(
      "more than 2 decimal places",
    );
  });
});

describe("tryParseEInvoiceXml", () => {
  it("returns the invoice or error message as a value matching parseEInvoiceXml", () => {
    expect(tryParseEInvoiceXml(fixture("ubl-default-ns.xml"))).toEqual({ ok: true, value: parseEInvoiceXml(fixture("ubl-default-ns.xml")) });
    expect(tryParseEInvoiceXml("<Order><ID>1</ID></Order>")).toEqual({ ok: false, error: "Unknown XML format <Order>: not an e-invoice (CII or UBL)" });
    expect(tryParseEInvoiceXml(fixture("ubl-default-ns.xml").replace("<cbc:ID>INV-77</cbc:ID>", ""))).toEqual({
      ok: false,
      error: "Missing invoice number in e-invoice",
    });
  });

  it("only catches EInvoiceParseError and rethrows other errors such as non-string input", () => {
    expect(() => tryParseEInvoiceXml(null as unknown as string)).toThrow(TypeError);
  });
});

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

describe("embedded XML in PDFs", () => {
  it("prefers zugferd-invoice.xml alongside other attachments", async () => {
    const xml = fixture("cii-prefixes.xml");
    const pdf = await pdfWith([
      { name: "notiz.txt", content: "hallo" },
      { name: "anlage.xml", content: "<x/>" },
      { name: "zugferd-invoice.xml", content: xml },
    ]);
    expect(await extractEmbeddedXml(pdf)).toEqual({ filename: "zugferd-invoice.xml", xml });
    const read = await readEInvoice({ bytes: pdf, mimeType: "application/pdf", filename: "rechnung.pdf" });
    expect(read).toMatchObject({ source: "zugferd", invoice: { number: "RE-2026/0815", gross: 21563 } });
  });

  it("falls back to the first XML attachment", async () => {
    const xml = fixture("ubl-default-ns.xml");
    const pdf = await pdfWith([{ name: "Invoice INV-77.XML", content: xml }]);
    expect(await extractEmbeddedXml(pdf)).toEqual({ filename: "Invoice INV-77.XML", xml });
  });

  it("returns null for PDFs without attachments, images, and non-PDFs", async () => {
    const plain = await pdfWith([]);
    expect(await extractEmbeddedXml(plain)).toBeNull();
    expect(await extractEmbeddedXml(Buffer.from("not a pdf"))).toBeNull();
    expect(await readEInvoice({ bytes: plain, mimeType: "application/pdf", filename: "beleg.pdf" })).toBeNull();
    expect(await readEInvoice({ bytes: new Uint8Array([0xff, 0xd8, 0xff]), mimeType: "image/jpeg", filename: "beleg.jpg" })).toBeNull();
  });

  it("inflates attachments only up to the size limit", async () => {
    const bomb = `<a>${" ".repeat(MAX_EMBEDDED_BYTES)}</a>`;
    const pdf = await pdfWith([{ name: "factur-x.xml", content: bomb }]);
    expect(pdf.length).toBeLessThan(1024 * 1024);
    expect(await extractEmbeddedXml(pdf)).toBeNull();
  });

  it("inflates a stream only once even when many file specs reference it", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    await doc.attach(Buffer.from(`<a>${" ".repeat(MAX_EMBEDDED_BYTES)}</a>`, "utf8"), "x.xml", { mimeType: "text/xml" });
    await doc.save(); // embeds the attachment and creates /AF
    const stream = doc.catalog.lookup(PDFName.of("AF"), PDFArray).lookup(0, PDFDict).lookup(PDFName.of("EF"), PDFDict).get(PDFName.of("F"));
    // Without name tree and /AF, discovery scans all objects; 500 file specs share one deflate bomb
    doc.catalog.delete(PDFName.of("Names"));
    doc.catalog.delete(PDFName.of("AF"));
    for (let i = 0; i < 500; i++) {
      doc.context.register(doc.context.obj({ Type: "Filespec", F: PDFString.of(`x${i}.xml`), EF: { F: stream } }));
    }
    const pdf = await doc.save({ useObjectStreams: false });
    const start = performance.now();
    expect(await extractEmbeddedXml(pdf)).toBeNull();
    expect(performance.now() - start).toBeLessThan(2000);
  });

  it("gives up after MAX_EMBEDDED_ATTEMPTS distinct attachments", async () => {
    const xml = fixture("ubl-default-ns.xml");
    const junk = Array.from({ length: MAX_EMBEDDED_ATTEMPTS }, (_, i) => ({ name: `anlage-${i}.xml`, content: "not xml" }));
    expect(await extractEmbeddedXml(await pdfWith([...junk.slice(1), { name: "rechnung.xml", content: xml }]))).toEqual({ filename: "rechnung.xml", xml });
    expect(await extractEmbeddedXml(await pdfWith([...junk, { name: "rechnung.xml", content: xml }]))).toBeNull();
  });

  it("extracts XML from FlateDecode streams with trailing bytes before endstream and rejects corrupt streams", async () => {
    const xml = fixture("ubl-default-ns.xml");
    const { deflateSync } = await import("node:zlib");
    const makePdfWithRawFlate = async (contents: Uint8Array) => {
      const doc = await PDFDocument.create();
      doc.addPage();
      const ef = doc.context.register(doc.context.flateStream(new Uint8Array(0)));
      const raw = PDFRawStream.of(
        doc.context.obj({ Type: "EmbeddedFile", Subtype: PDFName.of("text/xml"), Filter: PDFName.of("FlateDecode"), Length: contents.length }),
        contents,
      );
      doc.context.assign(ef, raw);
      const spec = doc.context.register(doc.context.obj({ Type: "Filespec", F: PDFString.of("factur-x.xml"), EF: { F: ef } }));
      doc.catalog.set(PDFName.of("AF"), doc.context.obj([spec]));
      return doc.save({ useObjectStreams: false });
    };
    const compressed = deflateSync(Buffer.from(xml, "utf8"));
    const withTrailing = new Uint8Array([...compressed, 0x0d, 0x0a]);
    expect(await extractEmbeddedXml(await makePdfWithRawFlate(withTrailing))).toEqual({ filename: "factur-x.xml", xml });
    expect(await extractEmbeddedXml(await makePdfWithRawFlate(compressed.subarray(0, -5)))).toBeNull();
    expect(await extractEmbeddedXml(await makePdfWithRawFlate(new Uint8Array([0x78, 0x9c, 0xff, 0xff])))).toBeNull();
  });

  it("throws on XML files that are not an e-invoice", async () => {
    await expect(readEInvoice({ bytes: Buffer.from("<a><b></a>"), mimeType: "text/xml", filename: "x.xml" })).rejects.toThrow(EInvoiceParseError);
  });
});

describe("Angriff: a DOCTYPE wherever the parser reads it", () => {
  const rejected = "XML with DOCTYPE declaration is not allowed";

  it.each([
    ["before the root element", { before: `${DTD}\n` }],
    ["without space after DOCTYPE", { before: '<!DOCTYPEInvoice [ <!ENTITY f "Fake Corp"> ]>\n' }],
    ["inside the root element", { inside: DTD }],
    ["between a comment that contains “<![CDATA[” and a later “]]>”", { before: `<!-- <![CDATA[ -->\n${DTD}\n`, after: "\n<!-- ]]> -->\n" }],
    ["behind a processing instruction with an unclosed “<!--”", { before: `<?a <!-- ?>\n${DTD}\n` }],
    ["behind a processing instruction with an unclosed “<![CDATA[”", { before: `<?a <![CDATA[ ?>\n${DTD}\n` }],
    ["between “<!--” in a processing instruction and “-->” in a later one", { before: `<?a <!-- ?>\n${DTD}\n<?b --> ?>\n` }],
    ["behind an attribute value “<!--” of the root element", { rootAttr: ' a="<!--"', inside: DTD }],
    ["between attribute values “<!--” and “-->”", { inside: `<x a="<!--"/>${DTD}<x b="-->"/>` }],
    ["between CDATA that contains “<!--” and a later “-->”", { inside: `<x><![CDATA[ <!-- ]]></x>${DTD}<!-- -->` }],
    ["behind a section “<![x” that the parser reads as CDATA", { inside: `<![x <!-- ]]>${DTD}<!-- -->` }],
    ["behind a section “<![cdata[” in lower case", { inside: `<![cdata[ <!-- ]]>${DTD}<!-- -->` }],
    ["in the prolog behind a processing instruction with a quote that a later one closes", { before: `<?a " ?>\n${DTD}\n<?b " ?>\n` }],
    ["in the prolog behind a processing instruction with “<!--” and a quote", { before: `<?a <!-- " ?>\n${DTD}\n<?b --> " ?>\n` }],
  ])("rejects a DOCTYPE %s", (_where, parts) => {
    expect(outcome(withEntity(parts))).toBe(rejected);
  });

  it.each([
    ["in the prolog behind a comment “<!-->” that a later “-->” closes", { before: `<!--> x -->\n<?a " ?>\n${DTD}\n<?b " ?>\n` }],
    ["in the prolog behind a comment “<!--->” that a later “-->” closes", { before: `<!---> x -->\n<?a " ?>\n${DTD}\n<?b " ?>\n` }],
    ["in the prolog behind tab and CR LF", { before: `<?a " ?>\r\n\t${DTD}\r\n<?b " ?>\r\n` }],
  ])("rejects a DOCTYPE %s", (_where, parts) => {
    expect(outcome(withEntity(parts))).toBe(rejected);
  });

  it("rejects a DOCTYPE in the prolog behind a byte order mark", () => {
    expect(outcome(`\uFEFF${withEntity({ before: `<?a " ?>\n${DTD}\n<?b " ?>\n` })}`)).toBe(rejected);
  });

  it("rejects a processing instruction or comment behind white space that never ends as invalid XML, not as DOCTYPE", () => {
    expect(outcome(`\n<?a ${"x".repeat(1000)}`)).toMatch(/^Invalid XML/);
    expect(outcome(`\n\n<!-- ${"x".repeat(1000)}`)).toMatch(/^Invalid XML/);
  });

  it.each([
    ["with an external subset only", '<!DOCTYPE Invoice SYSTEM "invoice.dtd">'],
    ["without any subset", "<!DOCTYPE Invoice>"],
  ])("rejects a DOCTYPE %s, which declares no entity", (_what, doctype) => {
    expect(outcome(fixture("ubl-default-ns.xml").replace("<Invoice", `${doctype}\n<Invoice`))).toBe(rejected);
  });

  it("does not declare entities with a DOCTYPE in lower case", () => {
    expect(outcome(withEntity({ before: '<!doctype Invoice [ <!ENTITY f "Fake Corp"> ]>\n' }))).not.toContain("Fake Corp");
  });

  it("reads literal “<!DOCTYPE” in comments and CDATA, and the same tricks without a DOCTYPE, also in the prolog", () => {
    const plain = (xml: string) => xml.replace("&f;", "Plain Corp");
    const read = "read, seller “Plain Corp”";
    expect(
      outcome(
        plain(withEntity({ before: "<!-- <!DOCTYPE ignored -->\n" })).replace(
          /<cbc:Name>([^<]+)<\/cbc:Name>/,
          "<cbc:Name><![CDATA[<!DOCTYPE literal> $1]]></cbc:Name>",
        ),
      ),
    ).toBe(read);
    expect(outcome(plain(withEntity({ before: "<?a <!-- ?>\n<?b --> ?>\n" })))).toBe(read);
    expect(outcome(plain(withEntity({ inside: '<x a="<!--"/><x b="-->"/>' })))).toBe(read);
    expect(outcome(plain(withEntity({ before: '<?xml-stylesheet href="a.xsl"?>\n<!-- <!DOCTYPE x> -->\n<!-->-->\n<?a " ?>\n<?b " ?>\n' })))).toBe(read);
  });
});

describe("entities", () => {
  it("decodes the five entities of XML and character references, and leaves names XML does not define", () => {
    const xml = fixture("ubl-default-ns.xml").replace(
      /<cbc:RegistrationName>[^<]+<\/cbc:RegistrationName>/,
      "<cbc:RegistrationName>M&#xFC;ller &amp; S&#246;hne &lt;GmbH&gt; &quot;&apos;&#0;&#x1;&#xD800; &nbsp;&euro;</cbc:RegistrationName>",
    );
    expect(outcome(xml)).toBe("read, seller “Müller & Söhne <GmbH> \"' &nbsp;&euro;”");
  });

  it("decodes tab, line feed and carriage return, drops U+FFFE and U+FFFF, and keeps a reference beyond Unicode as written", () => {
    // XML 1.0, §2.2, production [2]: #x9, #xA and #xD are characters, #xFFFE and #xFFFF are not; U+110000 does not exist
    const xml = fixture("ubl-default-ns.xml").replace(
      /<cbc:RegistrationName>[^<]+<\/cbc:RegistrationName>/,
      "<cbc:RegistrationName>A&#9;B&#10;C&#13;D&#xFFFE;E&#xFFFF;F&#x110000;G</cbc:RegistrationName>",
    );
    expect(outcome(xml)).toBe("read, seller “A\tB\nC\rDEF&#x110000;G”");
  });
});
