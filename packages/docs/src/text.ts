/** Ein Text für alle Sprachen oder einer je Sprache, etwa { en: "Overview", de: "Überblick" } */
export type Text = string | Readonly<Record<string, string>>;

/** Der Text in dieser Sprache, sonst der erste */
export const textIn = (lang: string, text: Text): string => (typeof text === "string" ? text : (text[lang] ?? Object.values(text)[0] ?? ""));

/** JSON für ein <script>: Ein „</script>“ in den Daten beendet es nicht */
export const scriptJson = (value: unknown): string => JSON.stringify(value).replaceAll("<", "\\u003c");

/** schema.org-Angaben samt Vorschaubild; neben @graph gehörte es zu keinem Eintrag */
export const structured = (data: object, image: string | undefined): object => ("@graph" in data ? data : { ...data, image });

export const escapeHtml = (text: string): string => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
