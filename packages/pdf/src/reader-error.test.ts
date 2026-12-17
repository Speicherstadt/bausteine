import { describe, expect, it, vi } from "vitest";
import * as pdf from "./index.ts";
import { source } from "./testing/readers.ts";

describe("PDF errors across server bundles", () => {
  it("recognises unreadable files in both directions across independent module copies", async () => {
    vi.resetModules();
    const other = await import("./index.ts");
    expect(other.PdfError).not.toBe(pdf.PdfError);
    for (const [producer, consumer] of [
      [pdf, other],
      [other, pdf],
    ] as const) {
      const reader = producer.createPdfReader();
      try {
        const error: unknown = await reader.pageCount(source("broken")).catch((reason: unknown) => reason);
        expect(error).toBeInstanceOf(producer.PdfError);
        expect(error).not.toBeInstanceOf(consumer.PdfError);
        expect(consumer.isPdfError(error) && error.code).toBe("unreadable");
      } finally {
        reader.close();
      }
    }
  });

  it("preserves job error codes independently of the message", async () => {
    vi.resetModules();
    const other = await import("./index.ts");
    for (const code of ["busy", "timeout", "aborted"] as const) {
      const error = new pdf.PdfError(code);
      error.message = "changed";
      expect(other.isPdfError(error)).toBe(true);
      expect(error.code).toBe(code);
    }
  });

  it("Angriff: a failed load cannot pass off a matching error name and code as a reader failure", async () => {
    const fields = { name: "PdfError", code: "unreadable" };
    const failure = Object.assign(new Error(new pdf.PdfError("unreadable").message), fields);
    const reader = pdf.createPdfReader();
    try {
      const result = await reader.pageCount({ key: "external", load: () => Promise.reject(failure) }).catch((error: unknown) => error);
      expect(result).toBe(failure);
      for (const value of [result, fields, new Error(), null, undefined]) expect(pdf.isPdfError(value)).toBe(false);
    } finally {
      reader.close();
    }
  });
});
