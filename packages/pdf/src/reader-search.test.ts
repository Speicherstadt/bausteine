import { describe, expect, it } from "vitest";
import { FIRST_BASELINE, FONT_SIZE, LEFT, textPdf } from "./testing/pdf.ts";
import { closingReaders, counted, source } from "./testing/readers.ts";

const reader = closingReaders();

const contract = textPdf([
  { lines: ["Vertrag zwischen Kunde und Lieferant", "Die Frist betraegt 30 Tage, die FRIST beginnt mit"] },
  { lines: ["Lieferung bis zum 14.", "Kein Wort hier"] },
  { lines: ["Frist am Ende"] },
]);

describe("searching a PDF", () => {
  it("finds a word on every page with its box, without regard to case", async () => {
    const { hits, truncated } = await reader().search(source("contract", contract), "frist");
    expect(truncated).toBe(false);
    expect(hits.map((hit) => hit.page)).toEqual([1, 1, 3]);
    const box = hits[0]?.boxes[0];
    // "Die " stands before it on the second line: 14 pt below the first baseline
    expect(box?.x).toBeGreaterThan(LEFT);
    expect(box?.y).toBeLessThan(FIRST_BASELINE + 14);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeGreaterThan(FIRST_BASELINE + 14);
    expect(box?.height).toBeGreaterThan(FONT_SIZE * 0.9);
    expect(hits[2]?.boxes[0]?.x).toBeCloseTo(LEFT, 0);
  });

  it("finds words that run over the end of a line, with a box on each line", async () => {
    const { hits } = await reader().search(source("contract", contract), "beginnt mit Lieferung");
    expect(hits).toEqual([]);
    const across = await reader().search(source("contract", contract), "Lieferant Die");
    expect(across.hits).toHaveLength(1);
    expect(across.hits[0]?.boxes).toHaveLength(2);
    expect(across.hits[0]?.boxes[1]?.y).toBeGreaterThan(across.hits[0]?.boxes[0]?.y ?? 0);
  });

  it("finds a word without its accents", async () => {
    const umlauts = textPdf([{ lines: ["Kosten fuer Äpfel und Birnen"] }]);
    expect((await reader().search(source("umlauts", umlauts), "apfel")).hits).toHaveLength(1);
  });

  it("finds a phrase with several spaces as with one", async () => {
    const { hits } = await reader().search(source("contract", contract), "  zwischen    Kunde ");
    expect(hits).toHaveLength(1);
  });

  it("stops at the most hits allowed and says so", async () => {
    const { hits, truncated } = await reader({ maxHits: 2 }).search(source("contract", contract), "frist");
    expect(hits).toHaveLength(2);
    expect(truncated).toBe(true);
  });

  it("searches only the first pages a reader gives sizes for, and says so", async () => {
    const { hits, truncated } = await reader({ maxPages: 2 }).search(source("contract", contract), "frist");
    expect(hits.map((hit) => hit.page)).toEqual([1, 1]);
    expect(truncated).toBe(true);
  });

  it("says a page had more matches than MuPDF returns at once instead of losing them silently", async () => {
    // 60 lines of 10 words each: 600 matches on one page, more than the 500 quads MuPDF's page.search returns
    const crowded = textPdf([{ lines: Array.from({ length: 60 }, () => "Frist Frist Frist Frist Frist Frist Frist Frist Frist Frist") }]);
    const { hits, truncated } = await reader().search(source("crowded", crowded), "frist");
    expect(truncated || hits.length === 600, `${hits.length} hits, truncated ${truncated}`).toBe(true);
  });

  it("finds nothing for a text that is nowhere", async () => {
    expect(await reader().search(source("contract", contract), "Kaution")).toEqual({ hits: [], truncated: false });
  });

  it("does not load the document for a text without a letter or digit", async () => {
    const { source: counting, loads } = counted("contract", contract);
    expect(await reader().search(counting, "  .-  ")).toEqual({ hits: [], truncated: false });
    expect(loads()).toBe(0);
  });

  it("Angriff: refuses a text longer than a sentence before it reaches the worker", async () => {
    const { source: counting, loads } = counted("contract", contract);
    await expect(reader().search(counting, "a".repeat(257))).rejects.toThrow(RangeError);
    await expect(reader().search(counting, 42 as unknown as string)).rejects.toThrow(RangeError);
    expect(loads()).toBe(0);
  });

  it("Angriff: characters with a meaning in patterns are searched as they are", async () => {
    const special = textPdf([{ lines: ["Preis (netto) [EUR] 100.* ?"] }]);
    expect((await reader().search(source("special", special), "(netto) [EUR] 100.*")).hits).toHaveLength(1);
    expect((await reader().search(source("special", special), "100.*")).hits).toHaveLength(1);
  });
});
