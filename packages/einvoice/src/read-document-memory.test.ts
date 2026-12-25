import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const reader = fileURLToPath(new URL("./read-document.ts", import.meta.url));

/** Peak memory in MB of a process of its own that reads 500,000 elements, 90 levels deep, under `wrapper` */
function peakMb(dir: string, wrapper: string): number {
  const file = join(dir, `${wrapper}.xml`);
  writeFileSync(file, `<Invoice><${wrapper}>${"<a>".repeat(90)}${"<b/>".repeat(500_000)}${"</a>".repeat(90)}</${wrapper}></Invoice>`);
  const script = `import { readFileSync } from "node:fs";
    import { readEInvoiceDocument } from ${JSON.stringify(reader)};
    readEInvoiceDocument(readFileSync(${JSON.stringify(file)}, "utf8"));
    console.log(Math.round(process.resourceUsage().maxRSS / 1024));`;
  return Number(execFileSync(process.execPath, ["-e", script], { encoding: "utf8", timeout: 60_000 }));
}

describe("Angriff: memory of showing a received e-invoice", () => {
  it("needs for elements nested in a supporting document about as much as anywhere else", () => {
    const dir = mkdtempSync(join(tmpdir(), "einvoice-"));
    try {
      expect(peakMb(dir, "AdditionalDocumentReference")).toBeLessThan(peakMb(dir, "x") * 1.4);
    } finally {
      rmSync(dir, { recursive: true });
    }
  }, 150_000);
});
