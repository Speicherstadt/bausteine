/*
 * Smallest PDFs with a text layer for the tests, written by hand so the expected positions come from the file and not
 * from the code under test: Helvetica 11 pt, the first line starts 50 pt from the left with its baseline 62 pt below the
 * top of the page box, each further line 14 pt lower.
 */

export const FONT_SIZE = 11;
export const LEFT = 50;
export const FIRST_BASELINE = 62;
export const A4: readonly [number, number, number, number] = [0, 0, 595, 842];

export interface TestPage {
  lines: string[];
  /** Additional text in content order. Positions refer to the unrotated page, y at the baseline from the top. */
  cells?: { x: number; y: number; text: string; size?: number }[];
  /** A separate line at 45 degrees across the middle of the page */
  diagonal?: string;
  /** /Rotate: the viewer turns the page clockwise by this angle */
  rotate?: 0 | 90 | 180 | 270;
  /** MediaBox as lower left and upper right corner */
  box?: readonly [number, number, number, number];
  /** Bytes of comment in the content of the page, to make the file large */
  padding?: number;
}

const literal = (text: string): string => text.replace(/[()\\]/g, (char) => `\\${char}`);

export function textPdf(pages: TestPage[]): Uint8Array {
  const objects: string[] = [];
  const add = (body: string): number => objects.push(body);
  const catalog = add("<< /Type /Catalog /Pages 2 0 R >>");
  add("pages");
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const kids: number[] = [];
  for (const { lines, cells, diagonal, rotate = 0, box = A4, padding = 0 } of pages) {
    const text = lines.map((line, i) => `BT /F1 ${FONT_SIZE} Tf ${box[0] + LEFT} ${box[3] - FIRST_BASELINE - i * 14} Td (${literal(line)}) Tj ET`);
    for (const cell of cells ?? []) text.push(`BT /F1 ${cell.size ?? FONT_SIZE} Tf ${box[0] + cell.x} ${box[3] - cell.y} Td (${literal(cell.text)}) Tj ET`);
    if (diagonal) text.push(`BT /F1 18 Tf 0.707 0.707 -0.707 0.707 120 300 Tm (${literal(diagonal)}) Tj ET`);
    const stream = [...(padding > 0 ? [`%${"x".repeat(padding)}`] : []), ...text].join("\n");
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    const resources = `<< /Font << /F1 ${font} 0 R >> >>`;
    kids.push(add(`<< /Type /Page /Parent 2 0 R /MediaBox [${box.join(" ")}] /Rotate ${rotate} /Resources ${resources} /Contents ${content} 0 R >>`));
  }
  objects[1] = `<< /Type /Pages /Kids [${kids.map((kid) => `${kid} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  return file(objects, catalog);
}

/** The objects as a file, numbered from 1 in their order */
function file(objects: string[], catalog: number): Uint8Array {
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(out, (char) => char.charCodeAt(0));
}

/**
 * A page that is one image, as a scanner writes it. "colour": every pixel differs from the next like the noise of a
 * sensor, from a fixed seed, so the file is the same every time. "black and white": one bit per pixel, bars like lines
 * of text on white paper. The image takes `share` of the height of the page, from the bottom: above it the paper is white.
 * The page is A4 or `box`.
 */
export function scanPdf(kind: "colour" | "black and white", share = 1, box: readonly [number, number, number, number] = A4): Uint8Array {
  const [width, height] = [240, 340];
  let seed = 4711;
  const noise = (): number => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return 215 + ((seed >>> 24) % 32);
  };
  // In one bit per pixel 1 is white: 30 bytes a row, the bar from byte 3 to 26 in four of twenty rows
  const row = (y: number): number[] =>
    kind === "colour" ? Array.from({ length: width * 3 }, noise) : Array.from({ length: width / 8 }, (_, x) => (y % 20 < 4 && x >= 3 && x < 27 ? 0 : 255));
  const data = Array.from({ length: height }, (_, y) => String.fromCharCode(...row(y))).join("");
  const format = kind === "colour" ? "/ColorSpace /DeviceRGB /BitsPerComponent 8" : "/ColorSpace /DeviceGray /BitsPerComponent 1";
  const content = `q ${box[2]} 0 0 ${box[3] * share} 0 0 cm /Im Do Q`;
  return file(
    [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
      `<< /Type /Page /Parent 2 0 R /MediaBox [${box.join(" ")}] /Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ${format} /Length ${data.length} >>\nstream\n${data}\nendstream`,
    ],
    1,
  );
}

/** A page that draws the first of `forms` forms, each made by `content` and able to draw the one after it as /X */
function formsPdf(forms: number, content: (last: boolean) => string): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [${A4.join(" ")}] /Resources << /XObject << /X 5 0 R >> >> /Contents 4 0 R >>`,
    "<< /Length 5 >>\nstream\n/X Do\nendstream",
  ];
  for (let level = 1; level <= forms; level++) {
    const last = level === forms;
    const drawing = content(last);
    // Object 5 is the first form
    const resources = last ? "" : ` /Resources << /XObject << /X ${5 + level} 0 R >> >>`;
    objects.push(`<< /Type /XObject /Subtype /Form /BBox [${A4.join(" ")}]${resources} /Length ${drawing.length} >>\nstream\n${drawing}\nendstream`);
  }
  return file(objects, 1);
}

const DOT = "100 100 1 1 re f\n";

/**
 * A page that never finishes, in a file of three kilobytes: ten forms, each drawing the next one ten times, the last
 * a dot. Ten thousand million dots take a renderer days.
 */
export const endlessPdf = (): Uint8Array => formsPdf(10, (last) => (last ? DOT : "/X Do\n".repeat(10)));

/** A dot inside `depth` forms, each drawing the next one once: deep enough, MuPDF runs out of stack while it reads the page */
export const nestedPdf = (depth: number): Uint8Array => formsPdf(depth, (last) => (last ? DOT : "/X Do\n"));
