/** Ein Text für alle Sprachen oder einer je Sprache, etwa { en: "Overview", de: "Überblick" } */
export type Text = string | Readonly<Record<string, string>>;

/** Der Text in dieser Sprache, sonst der erste */
export const textIn = (lang: string, text: Text): string => (typeof text === "string" ? text : (text[lang] ?? Object.values(text)[0] ?? ""));
