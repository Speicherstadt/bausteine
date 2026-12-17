import { describe, expect, it } from "vitest";
import { type Line, type PageText, tableRows, textColumns } from "./index.ts";
import { textPdf } from "./testing/pdf.ts";
import { closingReaders, source } from "./testing/readers.ts";

const reader = closingReaders();
const text = (line: Line) => line.words.map((word) => word.text).join(" ");
const cell = (x: number, y: number, text: string) => ({ x, y, text });

describe("reading a positioned text layer", () => {
  it.each([0, 90, 180, 270] as const)("associates values with their rows and preserves a missing middle cell at %i degrees", async (rotate) => {
    // All descriptions first, then all quantities, then the amounts in the opposite order.
    const cells = [
      cell(40, 50, "Item"),
      cell(40, 70, "Paper"),
      cell(40, 90, "Ink"),
      cell(204, 50, "Quantity"),
      cell(200, 71, "2"),
      cell(340, 50, "Amount"),
      cell(352, 90, "5.00"),
      cell(346, 70, "12.00"),
    ];
    const page = await reader().pageText(source("bill", textPdf([{ lines: [], cells, rotate }])), 1);
    const original = structuredClone(page);
    const { rows, truncated } = tableRows(page);
    expect(truncated).toBe(false);
    expect(rows.map((row) => row.rotation)).toEqual([rotate, rotate, rotate]);
    expect(rows.map((row) => row.cells.map(({ column, line }) => [column, text(line)]))).toEqual([
      [
        [0, "Item"],
        [1, "Quantity"],
        [2, "Amount"],
      ],
      [
        [0, "Paper"],
        [1, "2"],
        [2, "12.00"],
      ],
      [
        [0, "Ink"],
        [2, "5.00"],
      ],
    ]);
    expect(rows[1]!.cells[0]!.line.words[0]).toBe(page.lines[1]!.words[0]);
    expect(page).toEqual(original);
  });

  it.each([0, 90, 180, 270] as const)("keeps a centred address together below a heading and above a footer at %i degrees", async (rotate) => {
    const cells = [
      cell(40, 40, "Heading across both columns of the document"),
      cell(85, 80, "20457"),
      cell(190, 80, "Company"),
      cell(78, 96, "Hamburg"),
      cell(190, 96, "Reminder"),
      cell(40, 140, "Footer across both columns of the document"),
    ];
    const page = await reader().pageText(source("address", textPdf([{ lines: [], cells, rotate, diagonal: "DrAfT" }])), 1, { includeDiagonal: true });
    const original = structuredClone(page);
    const result = textColumns(page);
    expect(result.columns.map((column) => column.lines.map(text))).toEqual([
      ["Heading across both columns of the document"],
      ["20457", "Hamburg"],
      ["Company", "Reminder"],
      ["Footer across both columns of the document"],
    ]);
    expect(result.columns[1]!.lines[0]).toBe(page.lines[1]);
    expect(result.diagonalLines).toEqual(["DrAfT"]);
    expect(tableRows(page).diagonalLines).toEqual(["DrAfT"]);
    expect(page).toEqual(original);
  });

  it("keeps a narrow value four points to the left of its heading and separates writing directions", () => {
    const line = (x: number, y: number, text: string, rotation: Line["rotation"] = 0): Line => ({
      rotation,
      words: [{ x, y, width: 3, height: 10, text }],
    });
    const page: PageText = {
      width: 100,
      height: 100,
      truncated: true,
      lines: [line(10, 40, "A"), line(30, 40, "1"), line(10, 15, "B"), line(34, 15, "I"), line(30, 40, "C", 90)],
    };
    expect(tableRows(page).rows.map((row) => row.cells.map((c) => c.column))).toEqual([[0, 1], [0, 1], [0]]);
    expect(textColumns(page).columns.map((col) => col.lines.map(text))).toEqual([["B", "A"], ["I", "1"], ["C"]]);
    expect(tableRows(page).truncated).toBe(true);
    expect(textColumns(page).truncated).toBe(true);
  });

  it.each([0, 90, 180, 270] as const)("keeps a four-point offset at fractional page coordinates at %i degrees", async (rotate) => {
    const cells = [cell(40, 50, "Item"), cell(40, 70, "Paper"), cell(256.04, 50, "Code"), cell(252.04, 70, "I")];
    const page = await reader().pageText(source("bill", textPdf([{ lines: [], cells, rotate }])), 1);
    expect(tableRows(page).rows.map((row) => row.cells.map((c) => c.column))).toEqual([
      [0, 1],
      [0, 1],
    ]);
    expect(textColumns(page).columns.map((col) => col.lines.map(text))).toEqual([
      ["Item", "Paper"],
      ["Code", "I"],
    ]);
  });

  it("keeps a scan empty and never invents diagonal lines", () => {
    const page: PageText = { width: 595, height: 842, lines: [], truncated: false };
    expect(tableRows(page)).toEqual({ width: 595, height: 842, rows: [], truncated: false });
    expect(textColumns(page)).toEqual({ width: 595, height: 842, columns: [], truncated: false });
  });
});
