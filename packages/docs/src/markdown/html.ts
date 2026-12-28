/**
 * HTML in der Quelle, wie md_in_html es liest: In `<div markdown>` steht Markdown, `<p markdown>` ist
 * ein Absatz mit seiner Klasse, und in anderem HTML beendet eine Leerzeile den Block nicht.
 */
import { fenceAfter } from "./fence.ts";

const OPEN_MARKDOWN = /^( *<(?:div|section|article|figure)\b[^>]*?) +markdown(?:="(?:1|block)")?([^>]*>) *$/;
const PARAGRAPH = /^( *)<p\b((?:[^>"]|"[^"]*")*?) +markdown(?:="(?:1|span)")?((?:[^>"]|"[^"]*")*)>/;
const TAGS = /<(\/?)(?:div|section|article|figure)\b[^>]*>/g;

/** class="a b" id="c" → { .a .b #c } */
const attributeList = (attributes: string) => {
  // Nur Namen: Alles andere stünde danach als Text im Markdown und damit als HTML auf der Seite
  const classes =
    /\bclass="([^"]*)"/
      .exec(attributes)?.[1]
      ?.split(/\s+/)
      .filter((name) => /^[\w-]+$/.test(name)) ?? [];
  const id = /\bid="([\w-]+)"/.exec(attributes)?.[1];
  const list = [...(id ? [`#${id}`] : []), ...classes.map((name) => `.${name}`)];
  return list.length ? `{ ${list.join(" ")} }` : "";
};

/** `<p markdown>…</p>`, auch über mehrere Zeilen, als Absatz mit Attributliste */
const paragraphs = (lines: string[]) => {
  const out: string[] = [];
  let fence = "";
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    fence = fenceAfter(line, fence);
    const open = fence ? null : line.match(PARAGRAPH);
    const end = open ? lines.findIndex((other, index) => index >= at && /<\/p> *$/.test(other)) : -1;
    if (!open || end === -1) {
      out.push(line);
      continue;
    }
    const [start = "", indent = "", before = "", after = ""] = open;
    const inner = lines.slice(at, end + 1);
    inner[0] = indent + (inner[0] ?? "").slice(start.length);
    inner[inner.length - 1] = (inner.at(-1) ?? "").replace(/<\/p> *$/, "");
    const list = attributeList(before + after);
    out.push("", ...inner.filter((text) => text.trim()), ...(list ? [indent + list] : []), "");
    at = end;
  }
  return out;
};

const INLINE_OPEN = /^ {0,3}<(?:a|span|em|strong|b|i|kbd|sup|sub|small|abbr)\b[^>]*>\s*$/i;

/** Ein Tag im Fließtext allein auf seiner Zeile: Für CommonMark begänne damit ein Block aus rohem HTML */
const inlineTags = (lines: string[]) => {
  const out: string[] = [];
  let fence = "";
  for (let at = 0; at < lines.length; at++) {
    let line = lines[at] ?? "";
    fence = fenceAfter(line, fence);
    // Mit der nächsten Zeile verbunden, wenn dort Markdown steht
    while (!fence && INLINE_OPEN.test(line) && /^\s*(!?\[|[*_`\p{L}])/u.test(lines[at + 1] ?? "")) line += (lines[++at] ?? "").trimStart();
    out.push(line);
  }
  return out;
};

type State = { open: ("markdown" | "raw")[]; pre: boolean };

/** Merkt sich, welche Blöcke nach dieser Zeile offen sind */
const count = (line: string, { open, pre }: State, markdown: boolean): State => {
  const stack = [...open];
  // Außerhalb zählt nur eine Zeile, die mit HTML beginnt: `<div>` mitten im Text ist keines
  if (stack.length || /^ {0,3}</.test(line)) {
    for (const [, closing] of line.matchAll(TAGS)) {
      if (closing) stack.pop();
      else stack.push(markdown ? "markdown" : "raw");
    }
  }
  return { open: stack, pre: /<pre\b/.test(line) ? !line.includes("</pre>") : pre && !line.includes("</pre>") };
};

/** Folgt nach den Leerzeilen HTML oder Eingerücktes, gehört die Leerzeile zum Block */
const continuesHtml = (lines: string[], at: number) => /^( *<| {4})/.test(lines.slice(at + 1).find((line) => line.trim()) ?? "");

const containers = (lines: string[]) => {
  const out: string[] = [];
  let fence = "";
  let state: State = { open: [], pre: false };
  for (const [at, line] of lines.entries()) {
    fence = fenceAfter(line, fence);
    if (fence) {
      out.push(line);
      continue;
    }
    const opening = OPEN_MARKDOWN.test(line);
    const closesMarkdown = /^ *<\/(div|section|article|figure)> *$/.test(line) && state.open.at(-1) === "markdown";
    const raw = state.open.at(-1) === "raw" && !state.pre;
    state = count(line, state, opening);
    if (opening) out.push(line.replace(OPEN_MARKDOWN, "$1$2"), "");
    else if (closesMarkdown) out.push("", line);
    else if (!raw || line.trim() || !continuesHtml(lines, at)) out.push(line);
  }
  return out;
};

export const translateHtml = (lines: string[]) => containers(paragraphs(inlineTags(lines)));
