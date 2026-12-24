import { describe, expect, it } from "vitest";
import { collectLines, type GlyphQuad, lineRotation } from "./words.ts";

/** An upright glyph: 6 wide, from 10 above to 2 below the baseline at y */
const glyph = (x: number, y: number): GlyphQuad => [x, y - 10, x + 6, y - 10, x, y + 2, x + 6, y + 2];

function collect(text: string, options: { maxWords?: number } = {}) {
  const lines = collectLines(options.maxWords ?? 100);
  for (const [row, line] of text.split("\n").entries()) {
    lines.beginLine([1, 0]);
    for (const [column, char] of [...line].entries()) lines.char(char, glyph(100 + column * 6, 50 + row * 14));
    lines.endLine();
  }
  return lines.result();
}

describe("lineRotation", () => {
  it("names the quarter turn of the writing direction, y growing downwards", () => {
    expect(lineRotation([1, 0])).toBe(0);
    expect(lineRotation([0, 1])).toBe(90);
    expect(lineRotation([-1, 0])).toBe(180);
    expect(lineRotation([0, -1])).toBe(270);
  });

  it("takes a slightly skewed scan line as the nearest quarter turn", () => {
    expect(lineRotation([0.998, 0.06])).toBe(0);
    expect(lineRotation([0.998, -0.06])).toBe(0);
    expect(lineRotation([-0.05, 0.99])).toBe(90);
  });
});

describe("collectLines", () => {
  it("splits a line at whitespace and boxes each word around its glyphs", () => {
    const { lines, truncated } = collect("Summe 119,00");
    expect(truncated).toBe(false);
    expect(lines).toEqual([
      {
        rotation: 0,
        words: [
          { text: "Summe", x: 100, y: 40, width: 30, height: 12 },
          { text: "119,00", x: 136, y: 40, width: 36, height: 12 },
        ],
      },
    ]);
  });

  it("treats a no-break space and a tab like a space, and several in a row as one gap", () => {
    const { lines } = collect("1 234,56\t €");
    expect(lines[0]?.words.map((word) => word.text)).toEqual(["1", "234,56", "€"]);
  });

  it("keeps the lines apart and drops a line of whitespace only", () => {
    const { lines } = collect("Netto\n   \nBrutto");
    expect(lines.map((line) => line.words.map((word) => word.text))).toEqual([["Netto"], ["Brutto"]]);
    expect(lines[1]?.words[0]?.y).toBe(68);
  });

  it("leaves out a diagonal line: boxed along the axes, a watermark would lie over the lines beneath it", () => {
    const lines = collectLines(100);
    lines.beginLine([1, 0]);
    for (const [column, char] of [..."Summe"].entries()) lines.char(char, glyph(100 + column * 6, 300));
    lines.endLine();
    // „ENTWURF“ from the lower left to the upper right across the page
    lines.beginLine([Math.SQRT1_2, -Math.SQRT1_2]);
    for (const [step, char] of [..."ENTWURF"].entries()) lines.char(char, glyph(100 + step * 60, 600 - step * 60));
    lines.endLine();
    lines.beginLine([1, 0]);
    for (const [column, char] of [..."119,00"].entries()) lines.char(char, glyph(100 + column * 6, 314));
    lines.endLine();
    expect(lines.result().lines.map((line) => line.words.map((word) => word.text))).toEqual([["Summe"], ["119,00"]]);
  });

  it("keeps successive diagonal lines separate on the same page", () => {
    const lines = collectLines(4, true);
    for (const [row, text] of ["Erster Entwurf", "Zweite Fassung"].entries()) {
      lines.beginLine([Math.SQRT1_2, Math.SQRT1_2]);
      for (const [i, char] of [...text].entries()) lines.char(char, glyph(100 + i * 4, 50 + row * 20 + i * 4));
      lines.endLine();
    }
    expect(lines.result()).toEqual({ lines: [], diagonalLines: ["Erster Entwurf", "Zweite Fassung"], truncated: false });
  });

  it("keeps the line of a skewed scan and of a stamp that is a little off the axis", () => {
    const lines = collectLines(100);
    for (const direction of [
      [0.998, 0.06],
      [0.966, -0.259],
      [0.259, 0.966],
    ] as const) {
      lines.beginLine(direction);
      lines.char("a", glyph(100, 50));
      lines.endLine();
    }
    expect(lines.result().lines.map((line) => line.rotation)).toEqual([0, 0, 90]);
  });

  it("boxes a turned word around all four corners of its glyphs", () => {
    const lines = collectLines(10);
    lines.beginLine([0, 1]);
    // Reading downwards: "upper left" of the glyph is at the right
    lines.char("A", [212, 100, 212, 106, 200, 100, 200, 106]);
    lines.char("B", [212, 106, 212, 112, 200, 106, 200, 112]);
    lines.endLine();
    expect(lines.result().lines).toEqual([{ rotation: 90, words: [{ text: "AB", x: 200, y: 100, width: 12, height: 12 }] }]);
  });

  it("rounds to hundredths of a point", () => {
    const lines = collectLines(10);
    lines.beginLine([1, 0]);
    lines.char("x", [10.004, 20.006, 15.129, 20.006, 10.004, 30.333, 15.129, 30.333]);
    lines.endLine();
    expect(lines.result().lines[0]?.words[0]).toEqual({ text: "x", x: 10, y: 20.01, width: 5.13, height: 10.33 });
  });

  it("Angriff: a page of endless words is cut at the limit and says so", () => {
    const { lines, truncated } = collect("a b c d e\nf g h", { maxWords: 3 });
    expect(lines.flatMap((line) => line.words.map((word) => word.text))).toEqual(["a", "b", "c"]);
    expect(truncated).toBe(true);
  });

  it("does not report a page as cut that has exactly as many words as allowed", () => {
    expect(collect("a b c", { maxWords: 3 }).truncated).toBe(false);
  });
});
