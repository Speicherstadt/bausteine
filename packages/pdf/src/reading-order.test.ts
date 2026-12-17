import { describe, expect, it } from "vitest";
import { type Line, type PageText, readingBlocks, tableRows, textColumns } from "./index.ts";
import { textPdf } from "./testing/pdf.ts";
import { closingReaders, source } from "./testing/readers.ts";

const reader = closingReaders();
const text = (line: Line) => line.words.map((word) => word.text).join(" ");
const cell = (x: number, y: number, text: string) => ({ x, y, text });
const mm = (value: number) => (value * 72) / 25.4;

describe("a final line above a narrower table", () => {
  function letter(spacing: number, count: number, { city = true, firstAmount = true } = {}) {
    const address = [
      cell(40, 50, "Beispiel GmbH"),
      cell(40 + mm(60), 50, "Firma"),
      cell(40, 57.24, "Hafenweg 3"),
      cell(40 + mm(60), 57.24, "Mahnung"),
      cell(40, 64.48, "20457"),
      cell(40 + mm(60), 64.48, "Datum"),
    ];
    if (city) address.push(cell(40, 71.71, "Hamburg"));
    // The address and table share the same line spacing. Only the paragraph adds 0.1, 0.3 or 0.6 em.
    const start = address.at(-1)!.y + 7.24 + 11 * spacing;
    for (let i = 0; i < count; i++) {
      const y = start + 7.24 * i;
      address.push(cell(40, y, String(i + 1)), cell(40 + mm(8), y, "Rechnung"));
      if (firstAmount || i > 0) address.push(cell(40 + mm(68), y, "120.00"));
    }
    return address;
  }

  function withHeader(count: number, city = true) {
    const cells = letter(0, 0, { city });
    // The table columns are 10, 60 and 25 mm wide.
    const top = cells.at(-1)!.y;
    for (let i = 0; i <= count; i++) {
      const y = top + 7.24 * (i + 1);
      cells.push(cell(40, y, i ? String(i) : "Pos"), cell(40 + mm(10), y, i ? "RE-1" : "Rechnung"), cell(40 + mm(70), y, i ? "120" : "Offen"));
    }
    return cells;
  }

  it.each([0, 90, 180, 270] as const)("offers a second reading at equal spacing with the table rotated %i degrees", async (rotate) => {
    const read = reader();
    for (const count of [1, 3]) {
      const cells = withHeader(count);
      const page = await read.pageText(source(String(count), textPdf([{ lines: [], cells, rotate }])), 1);
      const original = structuredClone(page);
      const { blocks } = readingBlocks(page);
      expect(blocks.map(({ rows }) => rows.length)).toEqual([3, 1, count + 1]);
      expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457"]);
      const alternative = blocks[0]!.continuedColumn;
      expect(alternative?.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", "Hamburg"]);
      expect(alternative?.rotation).toBe(rotate);
      expect(alternative?.lines.at(-1)).toBe(page.lines[6]);
      expect(textColumns(page).columns).toEqual(blocks.flatMap((block) => block.columns));
      expect(page).toEqual(original);
    }
  });

  it.each(["Datum", "17.12.2026"])("separates the table below a short postcode next to %s", async (date) => {
    const cells = withHeader(1, false);
    // The date and the label below happen to end at the same position.
    cells[5]!.text = date;
    const page = await reader().pageText(source("short", textPdf([{ lines: [], cells }])), 1);
    // A narrower typeface leaves the postcode short of the second label.
    for (const word of page.lines[4]!.words) word.width = 25.57;
    const { blocks } = readingBlocks(page);
    expect(blocks.map(({ rows }) => rows.length)).toEqual([3, 2]);
    expect(blocks[0]!.continuedColumn).toBeUndefined();
  });

  it.each([0, 1, 2])("keeps a table out of the address when column %i of the first data row is empty", async (column) => {
    const cells = withHeader(1, false);
    cells.splice(cells.length - 3 + column, 1);
    const page = await reader().pageText(source("sparse-table", textPdf([{ lines: [], cells }])), 1);
    const { blocks } = readingBlocks(page);
    expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457"]);
    expect(blocks[0]!.continuedColumn).toBeUndefined();
    expect(blocks[1]!.rows[1]!.cells.map((cell) => cell.column)).toEqual([0, 1, 2].filter((i) => i !== column));
  });

  it("keeps right-aligned amounts in their column as an empty quantity column fills up", async () => {
    // A digit in 11 pt Helvetica measures 6.116 pt. Align all amounts on the right.
    const cells = ["5.00", "6.00", "10.00", "18.00"].flatMap((amount, i) => {
      const y = 50 + 16 * i;
      const quantity = i < 2 ? [] : [cell(140, y, String(i))];
      return [cell(40, y, i % 2 ? "Ink" : "Paper"), ...quantity, cell(200 + (5 - amount.length) * 6.116, y, amount)];
    });
    const page = await reader().pageText(source("right-aligned", textPdf([{ lines: [], cells }])), 1);
    expect(tableRows(page).rows.map(({ cells }) => cells.at(-1)!.column)).toEqual([2, 2, 2, 2]);
  });

  it.each(["right", "centre"])("keeps the table out of the address when its first amount is %s-aligned", async (alignment) => {
    const cells = withHeader(1, false);
    // The label "Offen" is 20.79 pt wider than the single digit beneath it.
    cells.at(-1)!.text = "0";
    cells.at(-1)!.x += alignment === "right" ? 20.79 : 20.79 / 2;
    const page = await reader().pageText(source("right-aligned-header", textPdf([{ lines: [], cells }])), 1);
    expect(readingBlocks(page).blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457"]);
  });

  it("keeps a single grid when two sparse rows are followed by two complete rows", async () => {
    const cells = withHeader(1, false);
    for (const entry of cells.slice(0, 6)) if (entry.x > 40) entry.x = 40 + mm(70);
    const page = await reader().pageText(source("sparse", textPdf([{ lines: [], cells }])), 1);
    const { blocks } = readingBlocks(page);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]!.continuedColumn).toBeUndefined();
  });

  it("does not offer a table value or a heading across both upper columns as a continuation", async () => {
    const read = reader();
    for (const city of [false, true]) {
      const cells = letter(0, 2, { city });
      if (city) cells[6]!.text = "A long heading across the two columns above";
      const page = await read.pageText(source(String(city), textPdf([{ lines: [], cells }])), 1);
      const { blocks } = readingBlocks(page);
      expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457"]);
      expect(blocks.every((block) => !block.continuedColumn)).toBe(true);
    }
  });

  it.each([0, 90, 180, 270] as const)("keeps the last line in its column at %i degrees", async (rotate) => {
    const cases = [0.1, 0.3, 0.6].flatMap((spacing) => [1, 2].map((count) => ({ spacing, count })));
    const pdf = source("letter", textPdf(cases.map(({ spacing, count }) => ({ lines: [], cells: letter(spacing, count), rotate }))));
    const read = reader();
    for (const [i, { count }] of cases.entries()) {
      const page = await read.pageText(pdf, i + 1);
      const { blocks } = readingBlocks(page);
      expect(blocks.map((block) => block.rows.length)).toEqual([4, count]);
      expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", "Hamburg"]);
      expect(blocks[0]!.columns[0]!.lines[3]).toBe(page.lines[6]);
      expect(blocks[1]!.rows[0]!.cells.map(({ column }) => column)).toEqual([0, 1, 2]);
      expect(textColumns(page).columns).toEqual(blocks.flatMap((block) => block.columns));
    }
  });

  it("keeps the city with the postcode when the other column ends one line earlier", async () => {
    const cells = letter(0.1, 2).filter(({ text }) => text !== "Datum");
    const page = await reader().pageText(source("short-right", textPdf([{ lines: [], cells }])), 1);
    const { blocks } = readingBlocks(page);
    expect(blocks.map(({ rows }) => rows.length)).toEqual([4, 2]);
    expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", "Hamburg"]);
  });

  it("keeps a centred final line with a narrower centred line above it", async () => {
    const cells = letter(0.1, 2);
    cells[4]!.x += 7;
    const page = await reader().pageText(source("centred", textPdf([{ lines: [], cells }])), 1);
    expect(textColumns(page).columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", "Hamburg"]);
  });

  it.each(["none", "gap", "heading"])("separates a table heading from a single-column title (earlier grid: %s)", async (earlier) => {
    const cells = [cell(40, 90, "Invoice"), cell(40, 106, "Outstanding items"), cell(40, 124, "1"), cell(72, 124, "Paper")];
    if (earlier === "gap") cells.unshift(cell(40, 20, "Company"), cell(200, 20, "Phone"));
    if (earlier === "heading") cells.unshift(cell(40, 58, "Company"), cell(140, 58, "Phone"), cell(40, 74, "Details across both columns"));
    const page = await reader().pageText(source("title", textPdf([{ lines: [], cells }])), 1);
    const { blocks } = readingBlocks(page);
    expect(blocks.slice(-3).map(({ columns }) => columns.map(({ lines }) => lines.map(text)))).toEqual([
      [["Invoice"]],
      [["Outstanding items"]],
      [["1"], ["Paper"]],
    ]);
  });

  it("keeps a heading spanning the upper grid separate even before a paragraph break", async () => {
    const cells = [cell(40, 50, "Left"), cell(103, 50, "Right"), cell(40, 63, "Heading across columns"), cell(40, 78, "1"), cell(65, 78, "Product")];
    const page = await reader().pageText(source("heading", textPdf([{ lines: [], cells }])), 1);
    expect(readingBlocks(page).blocks.map(({ columns }) => columns.length)).toEqual([2, 1, 2]);
  });

  it.each([true, false])("does not use a table value as the missing city (first row has an amount: %s)", async (withAmount) => {
    const cells = letter(0.1, 2, { city: false, firstAmount: withAmount });
    const pdf = source("missing", textPdf([{ lines: [], cells }]));
    const page = await reader().pageText(pdf, 1);
    const { blocks } = readingBlocks(page);
    expect(blocks.map((block) => block.rows.length)).toEqual([3, 2]);
    expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457"]);
  });
});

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
