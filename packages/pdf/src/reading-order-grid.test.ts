import { expect, it } from "vitest";
import { type Line, readingBlocks, tableRows } from "./index.ts";
import { textPdf } from "./testing/pdf.ts";
import { closingReaders, source } from "./testing/readers.ts";

const reader = closingReaders();
const text = (line: Line) => line.words.map((word) => word.text).join(" ");
const cell = (x: number, y: number, text: string, size = 11) => ({ x, y, text, size });

function letter(size: number, city: boolean, label = "Rechnung", start = 94) {
  // Centre the address at 156 pt. By default the second label reaches the city but stops short of the postcode.
  const cells = [
    cell(118, 50, "Beispiel GmbH"),
    cell(241, 50, "Firma"),
    cell(126, 57.24, "Hafenweg 3"),
    cell(241, 57.24, "Mahnung"),
    cell(140.71, 64.48, "20457"),
    cell(241, 64.48, "Datum"),
  ];
  if (city) cells.push(cell(133, 71.72, "Hamburg"));
  const spacing = size * 0.658;
  const header = cells.at(-1)!.y + spacing;
  const data = header + spacing;
  return [
    ...cells,
    cell(66, header, "Pos", size),
    cell(start, header, label, size),
    cell(265, header, "Offen", size),
    cell(66, data, "1", size),
    cell(start, data, "Rechnung RE-2026-001", size),
    cell(265, data, "120,00", size),
  ];
}

it.each([0, 90, 180, 270] as const)("keeps a centred address above a smaller table rotated %i degrees", async (rotate) => {
  const read = reader();
  for (const size of [9, 10]) {
    for (const city of [true, false]) {
      const cells = letter(size, city);
      const page = await read.pageText(source(`${size}-${city}`, textPdf([{ lines: [], cells, rotate }])), 1);
      const { blocks } = readingBlocks(page);
      expect(blocks.map(({ rows }) => rows.length)).toEqual([city ? 4 : 3, 2]);
      expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", ...(city ? ["Hamburg"] : [])]);
      expect(blocks[0]!.continuedColumn).toBeUndefined();
      expect(blocks[1]!.columns.map(({ lines }) => lines.map(text))).toEqual([
        ["Pos", "1"],
        ["Rechnung", "Rechnung RE-2026-001"],
        ["Offen", "120,00"],
      ]);
    }
  }
});

it.each([
  { date: false, uniform: false },
  { date: true, uniform: true },
  { date: false, uniform: true },
])("keeps the last two address lines together (date: $date, uniform spacing: $uniform)", async ({ date, uniform }) => {
  const size = 9;
  const cells = letter(size, true).filter((entry) => date || entry.text !== "Datum");
  if (uniform) {
    // In Helvetica the centre of a word box is 0.388 em above the baseline.
    const spacing = 7.24 - (11 - size) * 0.388;
    for (const entry of cells) {
      if (entry.size === size) entry.y += spacing - size * 0.658;
    }
  }
  const page = await reader().pageText(source("last-lines", textPdf([{ lines: [], cells }])), 1);
  const { blocks } = readingBlocks(page);
  expect(blocks.map(({ rows }) => rows.length)).toEqual([4, 2]);
  expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", "Hamburg"]);
});

it.each([
  { street: 66, date: true },
  { street: 126, date: true },
  { street: 66, date: false },
  { street: 104, date: false },
  { street: 126, date: false },
])("keeps a place name in the table out of the address (street at $street pt, date: $date)", async ({ street, date }) => {
  // The town appears only as a column label, directly under the centred postcode.
  const cells = [
    ...(date ? [] : [cell(street === 66 ? 66 : 118, 42.76, "Beispiel GmbH"), cell(241, 42.76, "Firma")]),
    cell(street, 50, "Hafenweg 3"),
    cell(241, 50, "Mahnung"),
    cell(140.71, 57.24, "20457"),
    ...(date ? [cell(241, 57.24, "Datum")] : []),
    cell(66, 63.16, "Pos", 9),
    cell(140.71, 63.16, "Hamburg", 9),
    cell(265, 63.16, "Offen", 9),
    cell(66, 69.08, "1", 9),
    cell(140.71, 69.08, "RE-1", 9),
    cell(265, 69.08, "120,00", 9),
  ];
  const page = await reader().pageText(source("missing-city", textPdf([{ lines: [], cells }])), 1);
  const { blocks } = readingBlocks(page);
  expect(blocks.map(({ rows }) => rows.length)).toEqual([date ? 2 : 3, 2]);
  expect(blocks[0]!.columns.flatMap(({ lines }) => lines.map(text))).not.toContain("Hamburg");
  expect(blocks[1]!.columns[1]!.lines.map(text)).toEqual(["Hamburg", "RE-1"]);
});

it("keeps a sparse table together when consecutive rows fill different pairs of columns", async () => {
  const cells = [
    cell(40, 58, "Paper"),
    cell(140, 58, "2"),
    cell(240, 66, "10.00"),
    cell(340, 66, "11.90"),
    cell(40, 72, "Ink", 9),
    cell(240, 72, "20.00", 9),
    cell(340, 72, "23.80", 9),
    cell(40, 78, "Pens", 9),
    cell(240, 78, "5.00", 9),
    cell(340, 78, "5.95", 9),
  ];
  const page = await reader().pageText(source("sparse-pairs", textPdf([{ lines: [], cells }])), 1);
  const { blocks } = readingBlocks(page);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.columns[3]!.lines.map(text)).toEqual(["11.90", "23.80", "5.95"]);
});

it("keeps a sparse table together when the type gets smaller and an empty column fills up", async () => {
  const cells = [
    cell(40, 50, "A"),
    cell(240, 50, "12"),
    cell(40, 58, "B"),
    cell(40, 64, "C", 9),
    cell(140, 64, "1", 9),
    cell(240, 64, "24", 9),
    cell(40, 70, "D", 9),
    cell(240, 70, "36", 9),
  ];
  const page = await reader().pageText(source("sparse", textPdf([{ lines: [], cells }])), 1);
  const { blocks } = readingBlocks(page);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.columns[2]!.lines.map(text)).toEqual(["12", "24", "36"]);
});

it("keeps a sparse table together when a previously filled quantity column empties", async () => {
  const cells = [
    cell(40, 50, "Item"),
    cell(140, 50, "Qty"),
    cell(240, 50, "Net"),
    cell(340, 50, "Gross"),
    cell(40, 58, "Paper"),
    cell(140, 58, "2"),
    cell(40, 66, "Ink"),
    cell(340, 66, "11.90"),
    cell(40, 72, "Pens", 9),
    cell(240, 72, "20.00", 9),
    cell(340, 72, "23.80", 9),
    cell(40, 78, "Pencils", 9),
    cell(240, 78, "5.00", 9),
    cell(340, 78, "5.95", 9),
  ];
  const page = await reader().pageText(source("sparse-quantity", textPdf([{ lines: [], cells }])), 1);
  const { blocks } = readingBlocks(page);
  expect(blocks).toHaveLength(1);
  expect(blocks[0]!.columns[3]!.lines.map(text)).toEqual(["Gross", "11.90", "23.80", "5.95"]);
});

it("keeps a centred address separate when a page number appears beside the company", async () => {
  const cells = [...letter(9, true), cell(520, 50, "1/1")];
  const page = await reader().pageText(source("letter-with-page-number", textPdf([{ lines: [], cells }])), 1);
  const { blocks } = readingBlocks(page);
  expect(blocks.map(({ rows }) => rows.length)).toEqual([4, 2]);
  expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", "Hamburg"]);
});

it.each([true, false])("separates a table with fewer cells than the letterhead (city in address: %s)", async (city) => {
  // With the town missing, the second label starts directly under the postcode.
  const cells = city ? letter(11, true) : letter(11, false, "Hamburg", 140.71);
  cells.push(cell(350, 50, "Page"), cell(410, 50, "1/1"));
  if (city) cells.push(cell(241, 71.72, "02.10.2026"));
  const page = await reader().pageText(source("wide-letterhead", textPdf([{ lines: [], cells }])), 1);
  const { blocks } = readingBlocks(page);
  expect(blocks.map(({ rows }) => rows.length)).toEqual([city ? 4 : 3, 2]);
  expect(blocks[0]!.columns[0]!.lines.map(text)).toEqual(["Beispiel GmbH", "Hafenweg 3", "20457", ...(city ? ["Hamburg"] : [])]);
  expect(blocks[1]!.columns[1]!.lines.map(text)[0]).toBe(city ? "Rechnung" : "Hamburg");
});

it("preserves debit and credit columns when a statement prints each date only once", async () => {
  // Left-aligned labels, right-aligned amounts. The first three entries share a date.
  const cells = [
    cell(40, 50, "Date"),
    cell(140, 50, "Description"),
    cell(240, 50, "Debit"),
    cell(340, 50, "Credit"),
    cell(440, 50, "Balance"),
    cell(40, 66, "01.03.2026"),
    cell(140, 66, "Paper"),
    cell(252, 66, "12.00"),
    cell(452, 66, "200.00"),
    cell(140, 82, "Ink"),
    cell(252, 82, "10.00"),
    cell(452, 82, "190.00"),
    cell(140, 98, "Pens"),
    cell(252, 98, "15.00"),
    cell(452, 98, "175.00"),
    cell(40, 114, "02.03.2026"),
    cell(140, 114, "Refund"),
    cell(352, 114, "10.00"),
    cell(452, 114, "185.00"),
    cell(40, 130, "03.03.2026"),
    cell(140, 130, "Transfer"),
    cell(352, 130, "50.00"),
    cell(452, 130, "235.00"),
  ];
  const page = await reader().pageText(source("statement", textPdf([{ lines: [], cells }])), 1);
  expect(tableRows(page).rows.map(({ cells }) => cells.map(({ column }) => column))).toEqual([
    [0, 1, 2, 3, 4],
    [0, 1, 2, 4],
    [1, 2, 4],
    [1, 2, 4],
    [0, 1, 3, 4],
    [0, 1, 3, 4],
  ]);
  expect(readingBlocks(page).blocks).toHaveLength(1);
});

it("keeps a statement continuation together when the first row omits the debit column", async () => {
  // A continuation page without repeated labels: Date, Ref., Description, Debit, Credit, Balance.
  // Three credits on the same day. Only the first has a reference. Two debits follow.
  const cells = [
    cell(40, 50, "01.03.2026"),
    cell(120, 50, "TR-334"),
    cell(200, 50, "Transfer"),
    cell(400, 50, "12.00"),
    cell(500, 50, "200.00"),
    cell(200, 66, "Refund"),
    cell(400, 66, "10.00"),
    cell(500, 66, "210.00"),
    cell(200, 82, "Cashback"),
    cell(400, 82, "15.00"),
    cell(500, 82, "225.00"),
    cell(40, 98, "02.03.2026"),
    cell(200, 98, "Paper"),
    cell(300, 98, "10.00"),
    cell(500, 98, "215.00"),
    cell(40, 114, "03.03.2026"),
    cell(200, 114, "Ink"),
    cell(300, 114, "50.00"),
    cell(500, 114, "165.00"),
  ];
  const page = await reader().pageText(source("statement-p2", textPdf([{ lines: [], cells }])), 1);
  expect(tableRows(page).rows.map(({ cells }) => cells.map(({ column }) => column))).toEqual([
    [0, 1, 2, 4, 5],
    [2, 4, 5],
    [2, 4, 5],
    [0, 2, 3, 5],
    [0, 2, 3, 5],
  ]);
  expect(readingBlocks(page).blocks).toHaveLength(1);
});
