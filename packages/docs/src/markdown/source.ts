/**
 * Schreibweisen von Python-Markdown, die CommonMark nicht kennt, werden vor dem Parsen übersetzt:
 * `!!! note "…"`, `??? question "…"` und `=== "…"` samt ihrem eingerückten Inhalt in ein Zitat mit
 * Marker (`> [!!note] …`), das boxes.ts wie die Hinweise von GitHub verarbeitet, und in
 * `<div markdown>` steht Markdown (html.ts). Die Quellen bleiben, wie sie sind.
 */
import { fenceAfter } from "./fence.ts";
import { translateHtml } from "./html.ts";

/** Nach dem Typ dürfen Zusätze wie `inline end` stehen */
const ADMONITION = /^( *)(!!!|\?\?\?\+?) +([\w-]+)((?: +[\w-]+)*)(?: +"(.*)")? *$/;
/** `===!` beginnt eine neue Gruppe; die Vorauswahl `===+` gibt es nicht, der erste Tab ist offen */
const TAB = /^( *)===(!\+|\+!|!|\+)? +"(.*)" *$/;

const indentOf = (line: string) => line.length - line.trimStart().length;

/** Zahl der Zeilen am Anfang, die zum Block mit dieser Einrückung gehören (ohne Leerzeilen am Ende). */
const bodyLength = (lines: string[], indent: number) => {
  const end = lines.findIndex((line) => line.trim() !== "" && indentOf(line) < indent);
  const body = lines.slice(0, end === -1 ? lines.length : end);
  return body.findLastIndex((line) => line.trim() !== "") + 1;
};

/** Im Titel gilt Markdown, HTML bleibt aber Text; in `Code` braucht es keinen Schutz */
const escapeTitle = (title: string) =>
  title
    .split(/(`[^`]*`)/)
    .map((part, at) => (at % 2 ? part : part.replaceAll("<", "\\<")))
    .join("");

type Block = { indent: string; marker: string; title: string };

const blockOf = (line: string): Block | undefined => {
  const [, indent = "", marker, type = "", , title] = line.match(ADMONITION) ?? [];
  if (marker) {
    // `!!! note ""` ist wie bei Material ein Kasten ohne Titel
    const untitled = title === "" ? "=" : "";
    const fold = marker === "!!!" ? untitled : marker.endsWith("+") ? "+" : "-";
    return { indent, marker: `[!!${type}]${fold}`, title: title ?? "" };
  }
  const tab = line.match(TAB);
  if (!tab) return;
  return { indent: tab[1] ?? "", marker: `[!!tab]${tab[2]?.includes("!") ? "!" : ""}`, title: tab[3] ?? "" };
};

/** Das Zitat steht für sich: Eine Zeile davor oder danach liefe sonst hinein */
const quoted = ({ indent, marker, title }: Block, body: string[], before: string | undefined, after: string | undefined) => {
  const lines = [`${marker} ${escapeTitle(title)}`.trimEnd(), ...(body.length ? ["", ...body] : [])];
  return [...(before?.trimStart().startsWith(">") ? [""] : []), ...lines.map((text) => `${indent}> ${text}`.trimEnd()), ...(after?.trim() ? [""] : [])];
};

const blocks = (lines: string[]): string[] => {
  const out: string[] = [];
  let fence = "";
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    fence = fenceAfter(line, fence);
    const block = fence ? undefined : blockOf(line);
    if (!block) {
      out.push(line);
      continue;
    }
    const deeper = block.indent.length + 4;
    const length = bodyLength(lines.slice(at + 1), deeper);
    const body = translate(lines.slice(at + 1, at + 1 + length).map((text) => text.slice(deeper)));
    out.push(...quoted(block, body, out.at(-1), lines[at + 1 + length]));
    at += length;
  }
  return out;
};

const translate = (lines: string[]): string[] => translateHtml(blocks(lines));

/** Mit CRLF (Git unter Windows) träfe kein Muster mit „bis Zeilenende“ */
export const translateSource = (source: string) => translate(source.split(/\r?\n/)).join("\n");
