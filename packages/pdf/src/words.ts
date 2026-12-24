/*
 * Builds words from the characters MuPDF reports line by line. MuPDF puts a space wherever the PDF leaves a gap between
 * glyphs, also where the file itself has no space character, so splitting at whitespace gives the words a reader sees.
 */
import type { Line, LineRotation, PageText } from "./types.ts";

/** Corners of a glyph as MuPDF gives them: upper left, upper right, lower left, lower right, each x then y */
export type GlyphQuad = readonly [number, number, number, number, number, number, number, number];

export interface LineCollector {
  beginLine: (direction: readonly [number, number]) => void;
  char: (char: string, quad: GlyphQuad) => void;
  endLine: () => void;
  result: () => Pick<PageText, "lines" | "diagonalLines" | "truncated">;
}

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Hundredths of a point are finer than any screen shows and keep the JSON short */
const round = (value: number): number => Math.round(value * 100) / 100;

/** Writing direction as the nearest quarter turn; y grows downwards, so (0, 1) reads top to bottom */
export function lineRotation([dx, dy]: readonly [number, number]): LineRotation {
  const quarter = Math.round(Math.atan2(dy, dx) / (Math.PI / 2));
  return ((((quarter % 4) + 4) % 4) * 90) as LineRotation;
}

/** So many degrees off a quarter turn a line is still placed along it: a skewed scan, a stamp a little askew */
const MAX_SKEW = 20;

/**
 * Whether a line runs close enough to an axis to be boxed along it. A diagonal one (a watermark across the page) is
 * left out of the selectable lines: its box would cover the lines beneath it, and nobody could mark them.
 */
export function alongAxis([dx, dy]: readonly [number, number]): boolean {
  const degrees = (Math.atan2(dy, dx) * 180) / Math.PI;
  return Math.abs(degrees - Math.round(degrees / 90) * 90) <= MAX_SKEW;
}

/**
 * Collects lines and their words. The positions are those of the page as it is displayed: MuPDF has turned it by its
 * /Rotate and moved the corner of its box to 0/0 before (pdf_page_obj_transform_box in source/pdf/pdf-page.c).
 */
export function collectLines(maxWords: number, includeDiagonal = false): LineCollector {
  const lines: Line[] = [];
  const diagonalLines: string[] = [];
  const diagonalWords: string[] = [];
  let count = 0;
  let truncated = false;
  let line: Line | undefined;
  let text = "";
  let box: Box | undefined;

  const endWord = () => {
    if (!text) return;
    if (count >= maxWords) truncated = true;
    else {
      count++;
      if (line && box) {
        line.words.push({
          text,
          x: round(box.left),
          y: round(box.top),
          width: round(box.right - box.left),
          height: round(box.bottom - box.top),
        });
      } else diagonalWords.push(text);
    }
    text = "";
    box = undefined;
  };

  return {
    beginLine: (direction) => {
      line = alongAxis(direction) ? { rotation: lineRotation(direction), words: [] } : undefined;
    },
    char: (char, quad) => {
      if (char.trim() === "") return endWord();
      if (!line) {
        if (includeDiagonal) text += char;
        return;
      }
      const xs = [quad[0], quad[2], quad[4], quad[6]];
      const ys = [quad[1], quad[3], quad[5], quad[7]];
      box = {
        left: Math.min(box?.left ?? Number.POSITIVE_INFINITY, ...xs),
        top: Math.min(box?.top ?? Number.POSITIVE_INFINITY, ...ys),
        right: Math.max(box?.right ?? Number.NEGATIVE_INFINITY, ...xs),
        bottom: Math.max(box?.bottom ?? Number.NEGATIVE_INFINITY, ...ys),
      };
      text += char;
    },
    endLine: () => {
      endWord();
      if (line && line.words.length > 0) lines.push(line);
      if (diagonalWords.length) {
        diagonalLines.push(diagonalWords.join(" "));
        diagonalWords.length = 0;
      }
      line = undefined;
    },
    result: () => (includeDiagonal ? { lines, diagonalLines, truncated } : { lines, truncated }),
  };
}
