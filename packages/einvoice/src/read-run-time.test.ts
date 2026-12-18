import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { readEInvoice } from "./read-pdf.ts";
import { extractFacturXXml } from "./zugferd.ts";

// Comments or CDATA sections that never end, in an e-invoice from outside (upload, receipt inbox)
const unclosed = (pattern: string, bytes = 400_000) => `<Invoice>${pattern.repeat(bytes / pattern.length)}`;

async function duration(read: () => Promise<unknown>): Promise<number> {
  const start = performance.now();
  await read().catch(() => undefined);
  return performance.now() - start;
}

describe("Angriff: run time of reading an e-invoice from outside", () => {
  it.each(["<!--", "<![CDATA["])(
    "rejects an XML file of 400 KB unclosed “%s” in under a second",
    async (pattern) => {
      const bytes = new TextEncoder().encode(unclosed(pattern));
      expect(await duration(() => readEInvoice({ bytes, mimeType: "application/xml", filename: "invoice.xml" }))).toBeLessThan(1000);
    },
    120_000,
  );

  it("rejects a PDF of a few KB with that XML attached in under a second", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    await doc.attach(Buffer.from(unclosed("<!--")), "factur-x.xml", { mimeType: "text/xml" });
    const bytes = await doc.save();
    expect(bytes.length).toBeLessThan(10_000);
    expect(await duration(() => readEInvoice({ bytes, mimeType: "application/pdf", filename: "invoice.pdf" }))).toBeLessThan(1000);
  }, 120_000);

  it("extractFacturXXml reads a PDF of 40 KB dictionary starts without a stream in under a second", async () => {
    const pattern = "/Type/EmbeddedFile/Subtype/text#2Fxml ";
    const pdf = new TextEncoder().encode(`%PDF-1.7\n${pattern.repeat(40_000 / pattern.length)}`);
    expect(await duration(async () => extractFacturXXml(pdf))).toBeLessThan(1000);
  }, 300_000);
});
