/** Markdown, das auf der gebauten Seite als Text stehen blieb: Der Build scheitert daran nicht. */

const CODE = /<(pre|code|script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->/g;

const RESTS: readonly RegExp[] = [
  // Hinweis im Stil von GitHub
  /<p\b[^>]*>\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][^<]*/g,
  // Tabs und Kästen von Python-Markdown
  /<p\b[^>]*>(?:=== (?:["']|&quot;|&#)|(?:!!!|\?\?\?\+?) [a-z])[^<]*/g,
  // Symbole von MkDocs Material
  /:(?:material|octicons|fontawesome|simple)-[a-z0-9-]+:/g,
  // Eine Liste ohne Leerzeile davor wird zu Zeilen im Absatz; die erste Zeile darf mit „1.“ beginnen
  /<p\b[^>]*>(?:(?!<\/p>)[\s\S])*?\n[ \t]*(?:[-*+]|\d+\.) [^<\n]*/g,
];

/** Je Fund ein Stück des Textes; in Codeblöcken darf alles stehen */
export const markdownRests = (html: string) => {
  // Ein Platzhalter bleibt: Sonst finge „`sequence` + 1“ am Zeilenanfang wie eine Liste an
  const text = html.replace(CODE, "…");
  return RESTS.flatMap((pattern) => text.match(pattern) ?? []).map((found) =>
    found
      .replace(/<[^>]*>/g, "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 60),
  );
};
