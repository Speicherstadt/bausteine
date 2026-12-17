import type { Line, LineRotation, PageText } from "./types.ts";

export interface TableCell {
  /** Zero-based within this block. An empty column has no cell in the row. */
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

export interface ReadingBlock {
  rotation: LineRotation;
  rows: TableRow[];
  /** Indexed by the column number of each cell in rows. */
  columns: TextColumn[];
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

type Row = [Position, ...Position[]];

function groupRows(cells: Position[]): Row[] {
  const rows: Row[] = [];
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

/** A single line spanning two cells of a neighbouring row can be a heading or footer. */
function spans(row: Row, neighbour?: Row): boolean {
  if (row.length !== 1 || !neighbour || neighbour.length < 2) return false;
  const [line] = row;
  return neighbour.filter((cell) => line.start < cell.end && line.end > cell.start).length >= 2;
}

/** Split before assigning columns so a narrow column in the next table cannot cut through a name above it. */
function* splitRows(rows: Row[]) {
  const distances = rows.map(([first], i) => first.middle - (rows[i - 1]?.[0].middle ?? first.middle));
  const gaps = distances.map((distance, i) => {
    if (i === 0) return false;
    const height = Math.max(rows[i - 1]![0].height, rows[i]![0].height);
    if (distance > 2.5 * height) return true;
    // A smaller break needs evidence of tighter spacing on both sides. A lone total often sits a little lower.
    if (i === 1 || i === rows.length - 1) return false;
    const spacing = Math.max(distances[i - 1]!, distances[i + 1]!);
    // collectLines rounds each position to 0.01 pt. A gap and 1.5 times the neighbouring spacing
    // can differ by up to 0.025 pt from rounding alone, depending on the page rotation.
    return distance > 1.25 * height && distance + 0.03 >= 1.5 * spacing;
  });
  // Only test against neighbours in the same area. A last address line may span several columns of the table below.
  const headings = rows.map((row, i) => (!gaps[i] && spans(row, rows[i - 1])) || (!gaps[i + 1] && spans(row, rows[i + 1])));
  let start = 0;
  for (let i = 1; i < rows.length; i++) {
    if (gaps[i] || headings[i - 1] || headings[i]) {
      yield rows.slice(start, i);
      start = i;
    }
  }
  yield rows.slice(start);
}

// Allow a small indent even for a single narrow glyph. Two cells in one row always get different columns.
// Compare in hundredths of a point as reported by collectLines (256.04 - 252.04 is just over 4 in binary).
const INDENT = 400;

/** The common horizontal extent groups left-, right- and centre-aligned lines. A wide heading alone cannot bridge two columns. */
function assignColumns(cells: Position[]): void {
  const occupied = new Set<number>();
  let column = -1;
  let start = -Infinity;
  let end = -Infinity;
  for (const cell of cells.sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (occupied.has(cell.row) || (cell.start >= end && Math.round((cell.start - start) * 100) > INDENT)) {
      column++;
      start = cell.start;
      occupied.clear();
      end = cell.end;
    } else {
      end = Math.min(end, cell.end);
    }
    occupied.add(cell.row);
    cell.column = column;
  }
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
    for (const rows of splitRows(groupRows(cells))) {
      assignColumns(rows.flat());
      yield { rotation, rows };
    }
  }
}

function asRows(rotation: LineRotation, rows: Row[]): TableRow[] {
  return rows.map((row) => ({ rotation, cells: row.map(({ line, column }) => ({ line, column })) }));
}

function asColumns(rotation: LineRotation, rows: Row[]): TextColumn[] {
  const columns: TextColumn[] = [];
  for (const row of rows) {
    for (const { column, line } of row) {
      columns[column] ??= { rotation, lines: [] };
      columns[column].lines.push(line);
    }
  }
  return columns;
}

/** Read across or down each block using its own column boundaries. */
export function readingBlocks({ lines, ...details }: PageText): PageDetails & { blocks: ReadingBlock[] } {
  const blocks = Array.from(groups(lines), ({ rotation, rows }) => ({ rotation, rows: asRows(rotation, rows), columns: asColumns(rotation, rows) }));
  return { ...details, blocks };
}

/** Cells in reading order. Use cell.column, not the array index, for a table with gaps. */
export function tableRows({ lines, ...details }: PageText): PageDetails & { rows: TableRow[] } {
  return { ...details, rows: [...groups(lines)].flatMap(({ rotation, rows }) => asRows(rotation, rows)) };
}

/** Read down each column, one block at a time. */
export function textColumns({ lines, ...details }: PageText): PageDetails & { columns: TextColumn[] } {
  return { ...details, columns: [...groups(lines)].flatMap(({ rotation, rows }) => asColumns(rotation, rows)) };
}
