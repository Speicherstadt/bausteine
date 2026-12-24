// Install the guards as soon as MuPDF loads. The real worker must start listening before its WebAssembly is ready.
void import("mupdf").then(({ PDFDocument, PDFPage }) => {
  const refuse = (): never => {
    throw new Error("Unexpected page access");
  };
  PDFDocument.prototype.loadPage = refuse;
  PDFPage.prototype.getBounds = refuse;
});
void import("../worker.ts");
