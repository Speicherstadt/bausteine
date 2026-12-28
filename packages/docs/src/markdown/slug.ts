/** Anker wie bisher, damit geteilte Links weiter treffen: toc von Python-Markdown und pymdownx.slugs. */

export type Anchors = "ascii" | "unicode";

/** Python-Markdown, toc.slugify (die Vorgabe von MkDocs) */
export const slugify = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[^\x20-\x7e\s]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[-\s]+/g, "-");

/** pymdownx.slugs.slugify(case=lower): Umlaute bleiben, jedes Leerzeichen wird ein Strich */
export const slugifyUnicode = (text: string) =>
  text
    .normalize("NFC")
    .replace(/<\/?[^>]*>/g, "")
    // toc fasst Leerraum zusammen, bevor es slugify ruft
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_\- ]/gu, "")
    .replaceAll(" ", "-");

export const slugifiers: Record<Anchors, (text: string) => string> = { ascii: slugify, unicode: slugifyUnicode };

/** toc.unique: a, a_1, a_2; aus a_1 wird a_2, nicht a_1_1 */
export const unique = (slug: string, taken: ReadonlySet<string>): string => {
  if (slug && !taken.has(slug)) return slug;
  const [, stem, number] = /^(.*)_([0-9]+)$/.exec(slug) ?? [];
  return unique(stem === undefined ? `${slug}_1` : `${stem}_${Number(number) + 1}`, taken);
};
