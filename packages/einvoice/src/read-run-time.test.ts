import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { readEInvoice } from "./read-pdf.ts";
import { extractFacturXXml } from "./zugferd.ts";

// Comments or CDATA sections that never end, in an e-invoice from outside (upload, receipt inbox)
const unclosed = (pattern: string, bytes = 400_000) => `<Invoice>${pattern.repeat(bytes / pattern.length)}`;

/** How reading ended (error name, null or read) and how long it took */
async function timed(read: () => Promise<unknown>): Promise<{ ended: string; ms: number }> {
  const start = performance.now();
  const ended = await read().then(
    (value) => (value === null ? "null" : "read"),
    (error: Error) => error.name,
  );
  return { ended, ms: performance.now() - start };
}

describe("Angriff: run time of reading an e-invoice from outside", () => {
  it.each(["<!--", "<![CDATA["])(
    "rejects an XML file of 400 KB unclosed “%s” in under a second",
    async (pattern) => {
      const bytes = new TextEncoder().encode(unclosed(pattern));
      const { ended, ms } = await timed(() => readEInvoice({ bytes, mimeType: "application/xml", filename: "invoice.xml" }));
      expect(ended).toBe("EInvoiceParseError");
      expect(ms).toBeLessThan(1000);
    },
    120_000,
  );

  it("rejects a PDF of a few KB with that XML attached in under a second", async () => {
    const doc = await PDFDocument.create();
    doc.addPage();
    await doc.attach(Buffer.from(unclosed("<!--")), "factur-x.xml", { mimeType: "text/xml" });
    const bytes = await doc.save();
    expect(bytes.length).toBeLessThan(10_000);
    const { ended, ms } = await timed(() => readEInvoice({ bytes, mimeType: "application/pdf", filename: "invoice.pdf" }));
    expect(ended).toBe("EInvoiceParseError");
    expect(ms).toBeLessThan(1000);
  }, 120_000);

  it.each(["<?a?><!---->", "<?a "])(
    "rejects an XML file of 2 MB “%s” in the prolog in under a second",
    async (pattern) => {
      const bytes = new TextEncoder().encode(`${pattern.repeat(2_000_000 / pattern.length)}<Invoice/>`);
      const { ended, ms } = await timed(() => readEInvoice({ bytes, mimeType: "application/xml", filename: "invoice.xml" }));
      expect(ended).toBe("EInvoiceParseError");
      expect(ms).toBeLessThan(1000);
    },
    300_000,
  );

  it("rejects an XML file of 2 MB closed comments in under a second", async () => {
    const bytes = new TextEncoder().encode(`<Invoice>${"<!---->".repeat(2_000_000 / 7)}</Invoice>`);
    const { ended, ms } = await timed(() => readEInvoice({ bytes, mimeType: "application/xml", filename: "invoice.xml" }));
    expect(ended).toBe("EInvoiceParseError");
    expect(ms).toBeLessThan(1000);
  }, 300_000);

  it.each([
    ["dictionary starts without a stream", "/Type/EmbeddedFile/Subtype/text#2Fxml "],
    ["other attachments without endstream", "1 0 obj<</Type/EmbeddedFile>>stream\n"],
    ["long numbers", `${"1".repeat(99_000)} stream\n`],
  ])(
    "extractFacturXXml finds nothing in a PDF of 400 KB %s in under a second",
    async (_what, pattern) => {
      const pdf = new TextEncoder().encode(`%PDF-1.7\n${pattern.repeat(400_000 / pattern.length)}`);
      const { ended, ms } = await timed(async () => extractFacturXXml(pdf));
      expect(ended).toBe("null");
      expect(ms).toBeLessThan(1000);
    },
    300_000,
  );
});
