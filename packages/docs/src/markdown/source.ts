/**
 * Schreibweisen von Python-Markdown, die CommonMark nicht kennt, werden vor dem Parsen übersetzt:
 * `!!! note "…"` in einen Hinweiskasten (`:::note[…]`), `??? question "…"` in `<details>`, und in
 * `<div markdown>` steht Markdown. Die Quellen bleiben, wie sie sind.
 */

/** Typen von Python-Markdown → Starlight */
const ASIDES: Record<string, string> = {
  note: "note",
  tip: "tip",
  warning: "caution",
  danger: "danger",
};

const BLOCK = /^( *)(!!!|\?\?\?\+?) +([a-z]+)(?: +"(.*)")? *$/;
const FENCE = /^ *(`{3,}|~{3,})/;

const escapeHtml = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Zahl der Zeilen am Anfang, die zum Block mit dieser Einrückung gehören (ohne Leerzeilen am Ende). */
const bodyLength = (lines: string[], indent: number) => {
  const end = lines.findIndex((line) => line.trim() !== "" && indentOf(line) < indent);
  const body = lines.slice(0, end === -1 ? lines.length : end);
  return body.findLastIndex((line) => line.trim() !== "") + 1;
};

const wrap = (marker: string, type: string, title: string | undefined, body: string[]) => {
  if (marker === "!!!") {
    const aside = ASIDES[type];
    if (!aside) throw new Error(`!!! ${type}: unbekannter Typ (${Object.keys(ASIDES).join(", ")})`);
    return [`:::${aside}${title ? `[${title}]` : ""}`, ...body, ":::"];
  }
  const open = marker.endsWith("+") ? "<details open>" : "<details>";
  return [open, `<summary>${escapeHtml(title ?? type)}</summary>`, "", ...body, "", "</details>"];
};

/** Der offene Codeblock nach dieser Zeile, "" außerhalb; darin wird nichts übersetzt. */
const fenceAfter = (line: string, fence: string) => {
  const marker = line.match(FENCE)?.[1];
  if (!marker) return fence;
  if (!fence) return marker;
  return marker.startsWith(fence) && line.trim() === marker ? "" : fence;
};

const admonitions = (lines: string[]): string[] =>
  lines.reduce(
    (done, line, at) => {
      if (at < done.next) return done;
      const fence = fenceAfter(line, done.fence);
      const block = fence ? null : line.match(BLOCK);
      if (!block) return { out: [...done.out, line], fence, next: at + 1 };
      const [, indent = "", marker = "", type = "", title] = block;
      const rest = lines.slice(at + 1);
      const length = bodyLength(rest, indent.length + 4);
      const body = admonitions(rest.slice(0, length).map((text) => text.slice(indent.length + 4)));
      const wrapped = wrap(marker, type, title, body).map((text) => (text ? indent + text : ""));
      return { out: [...done.out, ...wrapped], fence, next: at + 1 + length };
    },
    { out: [] as string[], fence: "", next: 0 },
  ).out;

const OPEN_MARKDOWN = /^( *<\w+\b[^>]*?) +markdown(?:="1")?(>) *$/;

const htmlLine = (line: string) => {
  if (OPEN_MARKDOWN.test(line)) return [line.replace(OPEN_MARKDOWN, "$1$2"), ""];
  return /^ *<\/div> *$/.test(line) ? ["", line] : [line];
};

/** `<div markdown>`: Leerzeilen um den Inhalt, damit CommonMark ihn als Markdown liest. */
const markdownInHtml = (lines: string[]) =>
  lines.reduce(
    (done, line) => {
      const fence = fenceAfter(line, done.fence);
      return { out: [...done.out, ...(fence ? [line] : htmlLine(line))], fence };
    },
    { out: [] as string[], fence: "" },
  ).out;

export const translateSource = (source: string) => markdownInHtml(admonitions(source.split("\n"))).join("\n");
