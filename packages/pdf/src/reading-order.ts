import type { Line, LineRotation, PageText } from "./types.ts";

export interface TableCell {
  /** Zero-based within this writing direction. An empty column has no cell in the row. */
  column: number;
  /** The original line, including the original word boxes in displayed page coordinates. */
  line: Line;
}

export interface TableRow {
  rotation: LineRotation;
  cells: TableCell[];
}

export interface TextColumn {
  rotation: LineRotation;
  lines: Line[];
}

type PageDetails = Omit<PageText, "lines">;

interface Position extends TableCell {
  start: number;
  end: number;
  middle: number;
  height: number;
  row: number;
}

/** Project onto the writing direction and the direction of the next row. Only relative distances matter. */
function position(line: Line): Position {
  const vertical = line.rotation === 90 || line.rotation === 270;
  const direction = line.rotation === 180 || line.rotation === 270 ? -1 : 1;
  let start = Infinity;
  let end = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (const word of line.words) {
    const x = vertical ? word.y : word.x;
    const y = vertical ? word.x : word.y;
    start = Math.min(start, x);
    end = Math.max(end, x + (vertical ? word.height : word.width));
    top = Math.min(top, y);
    bottom = Math.max(bottom, y + (vertical ? word.width : word.height));
  }
  return {
    line,
    start: direction === 1 ? start : -end,
    end: direction === 1 ? end : -start,
    middle: ((vertical ? -direction : direction) * (top + bottom)) / 2,
    height: bottom - top,
    row: 0,
    column: 0,
  };
}

function groupRows(cells: Position[]): Position[][] {
  const rows: Position[][] = [];
  for (const cell of cells.sort((a, b) => a.middle - b.middle)) {
    const row = rows.at(-1);
    const first = row?.[0];
    // Compare with the first cell to keep small differences from adding up across a row.
    if (row && first && cell.middle - first.middle <= Math.min(first.height, cell.height) / 3) row.push(cell);
    else rows.push([cell]);
    cell.row = rows.length - 1;
  }
  for (const row of rows) row.sort((a, b) => a.start - b.start);
  return rows;
}

// Allow a small indent even for a single narrow glyph. Two cells in one row always get different columns.
// Compare in hundredths of a point as reported by collectLines (256.04 - 252.04 is just over 4 in binary).
const INDENT = 400;

/** The common horizontal extent groups left-, right- and centre-aligned lines. A wide heading alone cannot bridge two columns. */
function assignColumns(cells: Position[]): number[] {
  const starts: number[] = [];
  const occupied = new Set<number>();
  let end = -Infinity;
  for (const cell of cells.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const start = starts.at(-1);
    if (start === undefined || occupied.has(cell.row) || (cell.start >= end && Math.round((cell.start - start) * 100) > INDENT)) {
      starts.push(cell.start);
      occupied.clear();
      end = cell.end;
    } else {
      end = Math.min(end, cell.end);
    }
    occupied.add(cell.row);
    cell.column = starts.length - 1;
  }
  return starts;
}

function* groups(lines: Line[]) {
  const directions = new Map<LineRotation, Position[]>();
  for (const line of lines) {
    if (!line.words.length) continue;
    const cells = directions.get(line.rotation) ?? [];
    cells.push(position(line));
    directions.set(line.rotation, cells);
  }
  for (const [rotation, cells] of directions) {
    const rows = groupRows(cells);
    const starts = assignColumns(cells);
    yield { rotation, rows, starts };
  }
}

/** Cells in reading order. Use cell.column, not the array index, for a table with gaps. */
export function tableRows({ lines, ...details }: PageText): PageDetails & { rows: TableRow[] } {
  const rows: TableRow[] = [];
  for (const group of groups(lines)) {
    for (const row of group.rows) rows.push({ rotation: group.rotation, cells: row.map(({ line, column }) => ({ line, column })) });
  }
  return { ...details, rows };
}

/** Read down each column. A line crossing a column boundary separates the blocks above and below it. */
export function textColumns({ lines, ...details }: PageText): PageDetails & { columns: TextColumn[] } {
  const columns: TextColumn[] = [];
  for (const { rotation, rows, starts } of groups(lines)) {
    const block = new Map<number, Line[]>();
    const flush = () => {
      for (const [, lines] of [...block].sort(([a], [b]) => a - b)) columns.push({ rotation, lines });
      block.clear();
    };
    for (const row of rows) {
      if (row.some((cell) => cell.end > (starts[cell.column + 1] ?? Infinity))) {
        flush();
        columns.push({ rotation, lines: row.map((cell) => cell.line) });
        continue;
      }
      for (const { column, line } of row) {
        const part = block.get(column) ?? [];
        part.push(line);
        block.set(column, part);
      }
    }
    flush();
  }
  return { ...details, columns };
}
