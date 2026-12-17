import { describe, expect, it } from "vitest";
import { alignTableRows, type Line, type PageText, type TableRow, tableRows } from "./index.ts";
import { textPdf } from "./testing/pdf.ts";
import { closingReaders, source } from "./testing/readers.ts";

const reader = closingReaders();
const cell = (x: number, y: number, text: string) => ({ x, y, text });
const mm = (value: number) => (value * 72) / 25.4;
const x = [0, 70, 105, 150, 205, 235].map((offset) => 40.04 + mm(offset));
const values = (row: TableRow) => row.cells.map(({ column, line }) => [column, line.words.map(({ text }) => text).join(" ")]);

describe("columns shared across blocks", () => {
  it("respects close column starts and leaves other writing directions alone", () => {
    const line = (x: number, y: number, text: string, rotation: Line["rotation"] = 0): Line => ({
      rotation,
      words: [{ x, y, width: 2, height: 10, text }],
    });
    const page: PageText = {
      width: 100,
      height: 100,
      truncated: false,
      lines: [line(10, 10, "A"), line(13, 10, "B"), line(10, 40, "a"), line(13, 40, "b"), line(50, 25, "C", 90)],
    };
    const { rows } = tableRows(page);
    const aligned = alignTableRows(rows.slice(1), rows[0]!);
    expect(aligned[0]!.cells.map(({ column }) => column)).toEqual([0, 1]);
    expect(aligned[1]).toEqual(rows[2]);
    expect(alignTableRows(rows, { rotation: 0, cells: [] })).toEqual(rows);
  });

  it.each([0, 90, 180, 270] as const)("keeps fragments and gaps under a complete header at %i degrees", async (rotate) => {
    const header = ["Name", "Phone", "Contact", "Bank", "Amount", "Notes"].map((label, i) => cell(x[i]! + (i === 4 ? 4 : 0), 50, label));
    const start = 50 + 16 + mm(8);
    const gaps = [5, 8, 12, 16, 24];
    const cells = gaps.flatMap((gap, i) => {
      const y = start + i * 16;
      // "Muster" is 33.62 pt wide in 11 pt Helvetica. Write the fragments out of order.
      return [cell(x[0]! + 33.62 + gap, y, "GmbH"), cell(x[0]!, y, "Muster"), cell(x[4]!, y, "120.00"), cell(x[5]!, y, "Note")];
    });
    const page = await reader().pageText(source("grid", textPdf([{ lines: [], cells: [...header, ...cells], rotate, box: [0, 0, 950, 620] }])), 1);
    const { rows } = tableRows(page);
    const original = structuredClone(rows);
    const data = rows.slice(1);
    expect(data.at(-1)!.cells).toHaveLength(4);
    const aligned = alignTableRows(data, rows[0]!);
    expect(aligned.map((row) => row.rotation)).toEqual(gaps.map(() => rotate));
    for (const row of aligned) {
      expect(values(row)).toEqual([
        [0, "Muster GmbH"],
        [4, "120.00"],
        [5, "Note"],
      ]);
    }
    const last = aligned.at(-1)!.cells[0]!.line;
    expect(last.words[0]).toBe(data.at(-1)!.cells[0]!.line.words[0]);
    expect(last.words[1]).toBe(data.at(-1)!.cells[1]!.line.words[0]);
    expect(rows).toEqual(original);
    expect(tableRows(page).rows).toEqual(original);
  });
});

const overlap = { matchByOverlap: true };

describe("column alignment by overlap", () => {
  const word = (x: number, width: number, text: string) => ({ x, y: 10, width, height: 10, text });
  const row = (...cells: ReturnType<typeof word>[][]): TableRow => ({
    rotation: 0,
    cells: cells.map((words, column) => ({ column, line: { rotation: 0, words } })),
  });

  it("counts the actual overlaps when one header label spans a shorter one", () => {
    const header = row([word(10, 78, "Long label")], [word(60, 12, "ID")], [word(100, 8, "No.")]);
    const data = [row([word(80, 5, "one")]), row([word(63, 5, "two")])];
    expect(alignTableRows(data, header, overlap).map(values)).toEqual([[[0, "one"]], [[1, "two"]]]);
  });

  it.each([0, 90, 180, 270] as const)("uses the entire phone number under an indented heading at %i degrees", async (rotate) => {
    const cells = ["Name", "Telefon", "Kontakt", "Bank", "Umsatz", "Notizen"].map((text, i) => cell(x[i]! + (i === 1 ? 6 : 0), 50, text));
    cells.push(cell(x[0]!, 70, "Muster"), cell(x[1]!, 70, "0 30 123456"), cell(x[4]!, 70, "120.00"));
    cells.push(cell(x[0]!, 90, "Muster"), cell(x[0]! + 50, 90, "GmbH"), cell(x[5]!, 90, "Notiz"));
    const page = await reader().pageText(source("contacts", textPdf([{ lines: [], cells, rotate, box: [0, 0, 950, 620] }])), 1);
    const { rows } = tableRows(page);
    const original = structuredClone(rows);
    const [header, ...data] = rows;
    expect(values(alignTableRows(data, header!)[0]!)).toEqual([
      [0, "Muster 0 30 123456"],
      [4, "120.00"],
    ]);
    const aligned = alignTableRows(data, header!, overlap);
    expect(aligned.map(values)).toEqual([
      [
        [0, "Muster"],
        [1, "0 30 123456"],
        [4, "120.00"],
      ],
      [
        [0, "Muster GmbH"],
        [5, "Notiz"],
      ],
    ]);
    const phone = aligned[0]!.cells[1]!.line;
    expect(phone.rotation).toBe(rotate);
    expect(phone.words).toHaveLength(3);
    for (const [i, word] of phone.words.entries()) expect(word).toBe(data[0]!.cells[1]!.line.words[i]);
    expect(rows).toEqual(original);
  });

  it("uses later words too and falls back to the start for zero or multiple matches", () => {
    const header = row([word(10, 20, "Name")], [word(60, 25, "Phone")], [word(100, 8, "ID")]);
    const data = [
      row([word(54, 5, "0"), word(61, 14, "30")]),
      row([word(54, 6, "touch")]),
      row([word(54, 47, "wide")]),
      row([word(54, 46, "one")]),
      row([word(120, 10, "past")]),
    ];
    expect(alignTableRows(data, header, overlap).map(values)).toEqual([[[1, "0 30"]], [[0, "touch"]], [[0, "wide"]], [[1, "one"]], [[2, "past"]]]);
  });
});
