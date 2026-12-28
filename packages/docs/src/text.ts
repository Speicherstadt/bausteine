/** Ein Text für alle Sprachen oder einer je Sprache, etwa { en: "Overview", de: "Überblick" } */
export type Text = string | Readonly<Record<string, string>>;

/** Der Text in dieser Sprache, sonst der erste */
export const textIn = (lang: string, text: Text): string => (typeof text === "string" ? text : (text[lang] ?? Object.values(text)[0] ?? ""));

/** JSON für ein <script>: Ein „</script>“ in den Daten beendet es nicht */
export const scriptJson = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

/** schema.org-Angaben samt Vorschaubild; neben @graph gehörte es zu keinem Eintrag */
export const structured = (data: object, image: string | undefined): object => ("@graph" in data ? data : { ...data, image });

export const escapeHtml = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** HTMLRewriter liefert Text und Attribute so, wie sie in der Datei stehen */
export const decodeHtml = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
    if (!name.startsWith("#")) return ENTITIES[name] ?? all;
    const hex = name[1]?.toLowerCase() === "x";
    return String.fromCodePoint(Number.parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10));
  });
