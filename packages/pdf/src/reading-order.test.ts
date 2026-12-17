import { describe, expect, it } from "vitest";
import { type Line, type PageText, readingBlocks, tableRows, textColumns } from "./index.ts";
import { textPdf } from "./testing/pdf.ts";
import { closingReaders, source } from "./testing/readers.ts";

const reader = closingReaders();
const text = (line: Line) => line.words.map((word) => word.text).join(" ");
const cell = (x: number, y: number, text: string) => ({ x, y, text });
const mm = (value: number) => (value * 72) / 25.4;

describe("independent text blocks", () => {
  it.each([8, 15])("keeps a name together above a table with number column width %i mm", async (width) => {
    // Baseline distances of two tightly set grids, separated by one paragraph.
    const cells = [
      cell(40, 50, "Mustermann"),
      cell(40 + mm(60), 50, "Firma"),
      cell(40, 57.24, "Beratungs GmbH"),
      cell(40 + mm(60), 57.24, "Mahnung"),
      cell(40, 77.68, "Nr."),
      cell(40, 84.91, "1"),
      cell(40 + mm(width), 77.68, "Offene Rechnung"),
      cell(40 + mm(width), 84.91, "Rechnung RE-2026-001"),
    ];
    const page = await reader().pageText(source("name", textPdf([{ lines: [], cells }])), 1);
    const { columns } = textColumns(page);
    expect(columns.map((column) => column.lines.map(text))).toEqual([
      ["Mustermann", "Beratungs GmbH"],
      ["Firma", "Mahnung"],
      ["Nr.", "1"],
      ["Offene Rechnung", "Rechnung RE-2026-001"],
    ]);
    const { blocks } = readingBlocks(page);
    expect(blocks.map((block) => block.columns)).toEqual([columns.slice(0, 2), columns.slice(2)]);
  });

  it.each([0, 90, 180, 270] as const)("assigns the same columns as on separate pages at %i degrees", async (rotate) => {
    const top = [cell(40, 50, "Product"), cell(200, 50, "Count"), cell(340, 50, "Amount"), cell(40, 70, "Paper"), cell(352, 70, "5.00")];
    const bottom = [cell(40, 160, "No."), cell(70, 160, "Description"), cell(250, 160, "Price"), cell(40, 180, "2"), cell(254, 180, "9.50")];
    const pdf = source("tables", textPdf([[...top, ...bottom], top, bottom].map((cells) => ({ lines: [], cells, rotate, diagonal: "DrAfT" }))));
    const read = reader();
    const page = await read.pageText(pdf, 1, { includeDiagonal: true });
    const separate = [await read.pageText(pdf, 2), await read.pageText(pdf, 3)];
    const rows = separate.flatMap((part) => tableRows(part).rows);
    expect(rows.map((row) => row.cells.map((c) => c.column))).toEqual([
      [0, 1, 2],
      [0, 2],
      [0, 1, 2],
      [0, 2],
    ]);
    expect(tableRows(page).rows).toEqual(rows);
    const original = structuredClone(page);
    const result = readingBlocks({ ...page, truncated: true });
    expect(result.blocks).toEqual(separate.flatMap((part) => readingBlocks(part).blocks));
    expect(result.blocks.map((block) => block.rotation)).toEqual([rotate, rotate]);
    expect(result.blocks[1]!.rows[0]!.cells[0]!.line).toBe(page.lines[5]);
    expect(result.blocks[1]!.columns[0]!.lines[0]!.words[0]).toBe(page.lines[5]!.words[0]);
    expect(result).toMatchObject({ width: page.width, height: page.height, truncated: true, diagonalLines: ["DrAfT"] });
    expect(page).toEqual(original);
  });

  it.each([0, 90, 180, 270] as const)("keeps a half-line break between tables at %i degrees", async (rotate) => {
    // The baselines are 16 points apart within each table and 24 points between the two.
    const cells = [
      cell(40, 72, "Item"),
      cell(200, 72, "Count"),
      cell(340, 72, "Amount"),
      cell(40, 88, "Paper"),
      cell(352, 88, "5.00"),
      cell(40, 112, "No."),
      cell(70, 112, "Description"),
      cell(250, 112, "Price"),
      cell(40, 128, "2"),
      cell(254, 128, "9.50"),
    ];
    const page = await reader().pageText(source("tables", textPdf([{ lines: [], cells, rotate }])), 1);
    expect(readingBlocks(page).blocks.map(({ rows }) => rows[1]!.cells.map(({ column }) => column))).toEqual([
      [0, 2],
      [0, 2],
    ]);
  });

  it("keeps a centred address separate from a date to its right", async () => {
    const cells = [cell(85, 50, "20457"), cell(290, 50, "12.12.2026"), cell(78, 66, "Hamburg"), cell(78, 130, "No."), cell(108, 130, "Name")];
    const page = await reader().pageText(source("letter", textPdf([{ lines: [], cells }])), 1);
    const { blocks } = readingBlocks(page);
    expect(blocks.map((block) => block.columns.map((column) => column.lines.map(text)))).toEqual([
      [["20457", "Hamburg"], ["12.12.2026"]],
      [["No."], ["Name"]],
    ]);
  });

  it("recognises a heading across both columns even without extra space above or below", async () => {
    const cells = [
      cell(40, 50, "Item"),
      cell(200, 50, "Amount"),
      cell(40, 66, "Heading across both columns of the document"),
      cell(40, 82, "No."),
      cell(90, 82, "Name"),
    ];
    const page = await reader().pageText(source("heading", textPdf([{ lines: [], cells }])), 1);
    expect(readingBlocks(page).blocks.map((block) => block.columns.length)).toEqual([2, 1, 2]);
  });

  it("recognises a heading over the last two columns of a three-column table", async () => {
    const cells = [cell(120, 50, "Amounts including tax"), cell(40, 66, "No."), cell(120, 66, "Net"), cell(200, 66, "Gross")];
    const page = await reader().pageText(source("amounts", textPdf([{ lines: [], cells }])), 1);
    expect(readingBlocks(page).blocks.map((block) => block.columns.length)).toEqual([1, 3]);
  });

  it("keeps a sparse last row in the same grid after slightly more space", async () => {
    const cells = [
      cell(40, 50, "Item"),
      cell(140, 50, "Count"),
      cell(200, 50, "Amount"),
      cell(40, 66, "Paper"),
      cell(140, 66, "2"),
      cell(204, 66, "5.00"),
      cell(40, 90, "Total"),
      cell(204, 90, "5.00"),
    ];
    const page = await reader().pageText(source("total", textPdf([{ lines: [], cells }])), 1);
    expect(
      tableRows(page)
        .rows.at(-1)!
        .cells.map((c) => c.column),
    ).toEqual([0, 2]);
  });
});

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
    expect(readingBlocks(page)).toEqual({ width: 595, height: 842, blocks: [], truncated: false });
  });
});
