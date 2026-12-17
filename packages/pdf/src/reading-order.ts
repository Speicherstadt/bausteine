import type { Line, LineRotation, PageText } from "./types.ts";

export interface TableCell {
  /** Zero-based within the block or reference grid. An empty column has no cell in the row. */
  column: number;
  /** The line with the original word boxes. Aligning to a header can join several fragments. */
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
  /** A second reading when the next block could also finish one column of this block. */
  continuedColumn?: TextColumn;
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

// Allow four points of indent. Compare in hundredths of a point as reported by collectLines
// (256.04 - 252.04 is just over 4 in binary).
const INDENT = 400;
const hundredths = (points: number) => Math.round(points * 100);

/** A single line spanning two cells of a neighbouring row can be a heading or footer. */
function spans(row: Row, neighbour?: Row): boolean {
  if (row.length !== 1 || !neighbour || neighbour.length < 2) return false;
  const [line] = row;
  return neighbour.filter((cell) => line.start < cell.end && line.end > cell.start).length >= 2;
}

/** Left-, right- or centre-aligned in the writing direction. */
function aligned(previous: Position, line: Position): boolean {
  const left = previous.start - line.start;
  const right = previous.end - line.end;
  return hundredths(Math.min(Math.abs(left), Math.abs(right), Math.abs((left + right) / 2))) <= INDENT;
}

/** A column of the upper grid ends over two narrower cells of the lower one.
 * Walk the sorted rows together, including when the last row still has both columns. */
function alignedAbove(above: Row, row: Row, below: Row): Position | undefined {
  if (below.length < 2) return;
  // Empty cells can leave two different grids with the same number of visible cells.
  let upper = 0;
  let lower = 0;
  for (const line of row) {
    while (upper < above.length && above[upper]!.end <= line.start) upper++;
    while (lower < below.length && below[lower]!.end <= line.start) lower++;
    const previous = above[upper];
    if (!previous || previous.start >= line.end || (above[upper + 1]?.start ?? Infinity) < line.end) continue;
    if ((below[lower + 1]?.start ?? Infinity) >= line.end) continue;
    if (aligned(previous, line)) return previous;
  }
}

/** Compare sorted cells in one pass. Empty cells may skip starts. */
function fitsGrid(row: Row, grid: Row): boolean {
  if (row.length > grid.length) return false;
  let i = 0;
  for (const cell of row) {
    while (i < grid.length && !aligned(grid[i]!, cell)) i++;
    if (i === grid.length) return false;
    i++;
  }
  return true;
}

interface Grid {
  cells: Row;
  column?: (cell: Position) => number;
}

function newColumns(widest: Grid, above: Row, below: Row): boolean {
  if (below.length <= above.length) return false;
  if (below.length >= widest.cells.length) return !fitsGrid(below, widest.cells);

  // The letterhead may include a page label and number. With fewer cells below,
  // require two of them in one earlier column. Right-aligned amounts can still
  // occupy distinct columns under left-aligned labels in a sparse table.
  widest.column ??= columnLookup(widest.cells, true);
  let previous = -1;
  for (const cell of below) {
    const column = widest.column(cell);
    // A value in the gap after the label can fill a previously empty column.
    if (column === previous && cell.start < widest.cells[column]!.end) return true;
    previous = column;
  }
  return false;
}

/** Require two consistent rows on each side. Filling gaps in the existing
 * grid is not a change, and the first data row may have gaps of its own. */
function changesGrid(above: Row, row: Row, below: Row, next: Row | undefined, allowShift: boolean): boolean {
  if (!next || !fitsGrid(next, below)) return false;
  if (row.length === 1) {
    // The other columns may have ended before both of the last two lines.
    if (!fitsGrid(row, above)) return false;
  } else {
    if (row.length !== above.length) return false;
    // When the type also shrinks, allow one column to change alignment, e.g. a centred postcode below a left-aligned street.
    let shifted = 0;
    for (const [i, cell] of row.entries()) {
      if (!aligned(above[i]!, cell)) shifted++;
    }
    if (shifted > (allowShift ? 1 : 0)) return false;
  }
  // A date can happen to end at the right edge of a label. Both upper rows
  // must fit the lower grid for this to be a table with previously empty cells.
  return !fitsGrid(row, below) || !fitsGrid(above, below);
}

/** Split before assigning columns so a narrow column in the next table cannot cut through a name above it. */
function* splitRows(rows: Row[]) {
  // collectLines rounds each position to 0.01 pt. A gap and 1.5 times the neighbouring spacing
  // can differ by up to 0.025 pt from rounding alone, depending on the page rotation.
  const rounding = 0.03;
  const distances = rows.map(([first], i) => first.middle - (rows[i - 1]?.[0].middle ?? first.middle));
  const gaps = distances.map((distance, i) => {
    if (i === 0) return false;
    const height = Math.max(rows[i - 1]![0].height, rows[i]![0].height);
    if (distance > 2.5 * height) return true;
    // A smaller break needs evidence of tighter spacing on both sides. A lone total often sits a little lower.
    if (i === 1 || i === rows.length - 1) return false;
    const spacing = Math.max(distances[i - 1]!, distances[i + 1]!);
    return distance > 1.25 * height && distance + rounding >= 1.5 * spacing;
  });
  // A column may continue for several lines after all other columns have ended.
  // Remember the grid only until a break or a heading.
  let widest: Grid | undefined;
  let start = 0;
  let previousHeading = false;
  for (const [i, row] of rows.entries()) {
    const above = gaps[i] ? undefined : rows[i - 1];
    const below = gaps[i + 1] ? undefined : rows[i + 1];
    if (!above) widest = undefined;
    let continuation: { previous: Position; line: Line } | undefined;
    if (widest && above && below) {
      const extra = distances[i + 1]! - distances[i]!;
      const uniform = Math.abs(extra) <= rounding;
      // Smaller type can tighten the spacing at a grid change, even without a paragraph break.
      const smaller = below[0].height + rounding < row[0].height;
      if (extra > rounding && alignedAbove(above, row, below)) {
        gaps[i + 1] = true;
      } else if (uniform && spans(row, below)) {
        const previous = alignedAbove(above, row, below);
        if (previous) continuation = { previous, line: row[0].line };
      } else if ((uniform || smaller) && !gaps[i + 2] && newColumns(widest, above, below)) {
        const next = rows[i + 2];
        if (changesGrid(above, row, below, next, smaller)) gaps[i + 1] = true;
        else if (smaller && row.length === 1 && above.length > 1 && i > start + 1) {
          // A lone postcode can line up with a label below. If it also lines up with
          // the name, the intervening street may have a different alignment.
          const earlier = rows[i - 2]!;
          gaps[i + 1] = changesGrid(earlier, above, below, next, fitsGrid(row, earlier));
        }
      }
    }
    const heading = spans(row, above) || (!gaps[i + 1] && spans(row, below));
    if (i > 0 && (gaps[i] || previousHeading || heading)) {
      yield { rows: rows.slice(start, i), continuation };
      start = i;
    }
    previousHeading = heading;
    // A sparse row does not narrow a grid already established by a wider header.
    if (heading) widest = undefined;
    else if (row.length > (widest?.cells.length ?? 1)) widest = { cells: row };
  }
  yield { rows: rows.slice(start), continuation: undefined };
}

/** The common horizontal extent groups left-, right- and centre-aligned lines. A wide heading alone cannot bridge two columns. */
function assignColumns(cells: Position[]): void {
  const occupied = new Set<number>();
  let column = -1;
  let start = -Infinity;
  let end = -Infinity;
  for (const cell of cells.sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (occupied.has(cell.row) || (cell.start >= end && hundredths(cell.start - start) > INDENT)) {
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
    for (const { rows, continuation } of splitRows(groupRows(cells))) {
      assignColumns(rows.flat());
      yield { rotation, rows, continuation };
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
  const blocks = Array.from(groups(lines), ({ rotation, rows, continuation }) => {
    const columns = asColumns(rotation, rows);
    const block: ReadingBlock = { rotation, rows: asRows(rotation, rows), columns };
    if (continuation) {
      const { previous, line } = continuation;
      block.continuedColumn = { rotation, lines: [...columns[previous.column]!.lines, line] };
    }
    return block;
  });
  return { ...details, blocks };
}

/** Cells in reading order. Use cell.column, not the array index, for a table with gaps. */
export function tableRows({ lines, ...details }: PageText): PageDetails & { rows: TableRow[] } {
  return { ...details, rows: [...groups(lines)].flatMap(({ rotation, rows }) => asRows(rotation, rows)) };
}

/** Count the boundaries at or before the fragment, even in a sparse row in a wide table. */
function columnAt(boundaries: number[], start: number): number {
  let left = 0;
  let right = boundaries.length;
  while (left < right) {
    const mid = Math.floor((left + right) / 2);
    if (boundaries[mid]! <= start) left = mid + 1;
    else right = mid;
  }
  return left;
}

/** Among labels starting before the cell ends, exactly one must reach past the
 * cell's start. Keep the two furthest ends for each prefix, even for nested labels. */
function matchByOverlap(labels: Position[], starts: number[]) {
  let best = { column: -1, end: -Infinity, second: -Infinity };
  const prefixes = labels.map((label, column) => {
    const end = hundredths(label.end);
    if (end > best.end) best = { column, end, second: best.end };
    else if (end > best.second) best = { ...best, second: end };
    return best;
  });
  return (cell: Position) => {
    // Coordinates are integral hundredths. A shared edge is not an overlap.
    const count = columnAt(starts, hundredths(cell.end) - 1);
    const match = prefixes[count - 1];
    const start = hundredths(cell.start);
    if (match && match.end > start && match.second <= start) return match.column;
  };
}

/** Index the reference row once, even when many short rows follow a wide one. */
function columnLookup(labels: Position[], byOverlap: boolean) {
  const starts = labels.map(({ start }) => hundredths(start));
  const overlap = byOverlap ? matchByOverlap(labels, starts) : undefined;
  // Allow indented labels, but never move a boundary past the midpoint of two close starts.
  const boundaries = starts.slice(1).map((start, i) => Math.max(start - INDENT, (starts[i]! + start) / 2));
  return (cell: Position) => overlap?.(cell) ?? columnAt(boundaries, hundredths(cell.start));
}

/** Align selected rows to a complete reference row in the same page coordinates.
 * The reference cells, in reading order, define the grid regardless of their block's column numbers. */
export function alignTableRows(rows: readonly TableRow[], header: TableRow, options: { matchByOverlap?: boolean } = {}): TableRow[] {
  const labels = header.cells.map(({ line }) => position(line));
  const lookup = columnLookup(labels, options.matchByOverlap ?? false);
  return rows.map((row) => {
    if (!labels.length || row.rotation !== header.rotation) return row;
    const cells: TableCell[] = [];
    for (const { line } of row.cells) {
      const column = lookup(position(line));
      const last = cells.at(-1);
      if (last?.column === column) {
        for (const word of line.words) last.line.words.push(word);
      } else {
        cells.push({ column, line: { rotation: line.rotation, words: [...line.words] } });
      }
    }
    return { rotation: row.rotation, cells };
  });
}

/** Read down each column, one block at a time. */
export function textColumns({ lines, ...details }: PageText): PageDetails & { columns: TextColumn[] } {
  return { ...details, columns: [...groups(lines)].flatMap(({ rotation, rows }) => asColumns(rotation, rows)) };
}
