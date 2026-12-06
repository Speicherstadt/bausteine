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
  for (const { lines, rotate = 0, box = A4, padding = 0 } of pages) {
    const text = lines.map((line, i) => `BT /F1 ${FONT_SIZE} Tf ${box[0] + LEFT} ${box[3] - FIRST_BASELINE - i * 14} Td (${literal(line)}) Tj ET`);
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
 * A page that never finishes, in a file of three kilobytes: ten forms, each drawing the next one ten times, the last
 * a dot. Ten thousand million dots take a renderer days.
 */
export function endlessPdf(): Uint8Array {
  const DEPTH = 10;
  const form = (content: string, next?: number): string =>
    `<< /Type /XObject /Subtype /Form /BBox [${A4.join(" ")}]${next ? ` /Resources << /XObject << /X ${next} 0 R >> >>` : ""} /Length ${content.length} >>\nstream\n${content}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [${A4.join(" ")}] /Resources << /XObject << /X 5 0 R >> >> /Contents 4 0 R >>`,
    "<< /Length 5 >>\nstream\n/X Do\nendstream",
  ];
  // Object 5 is the first form, each names the one after it
  for (let level = 1; level < DEPTH; level++) objects.push(form("/X Do\n".repeat(10), 5 + level));
  objects.push(form("100 100 1 1 re f\n"));
  return file(objects, 1);
}
