/**
 * Die Arten von Kästen: welche Schreibweise welchen von Starlights vier Typen bekommt und wie sie heißt.
 * Starlight übersetzt nur seine vier (deutsch „Achtung“ und „Gefahr“) und wählt für Seiten in
 * docs/<kürzel>/ die erste Sprache; deshalb bekommt jeder Kasten seinen Titel von hier.
 */
export type Variant = "note" | "tip" | "caution" | "danger";

const KINDS = {
  note: ["note", "Note", "Hinweis"],
  abstract: ["note", "Abstract", "Zusammenfassung"],
  info: ["note", "Info", "Info"],
  tip: ["tip", "Tip", "Tipp"],
  success: ["tip", "Success", "Erfolg"],
  question: ["note", "Question", "Frage"],
  warning: ["caution", "Warning", "Warnung"],
  failure: ["danger", "Failure", "Fehlschlag"],
  danger: ["danger", "Danger", "Gefahr"],
  bug: ["danger", "Bug", "Fehler"],
  example: ["note", "Example", "Beispiel"],
  quote: ["note", "Quote", "Zitat"],
  important: ["tip", "Important", "Wichtig"],
  caution: ["caution", "Caution", "Vorsicht"],
} as const satisfies Record<string, readonly [Variant, string, string]>;

export type BoxKind = keyof typeof KINDS;

/** Sprache → Titel je Art, etwa { fr: { important: "Important" } } */
export type BoxTitles = Readonly<Record<string, Partial<Record<BoxKind, string>>>>;

/** Andere Namen bei Material */
const ALIASES: Record<string, BoxKind> = {
  summary: "abstract",
  tldr: "abstract",
  todo: "info",
  hint: "tip",
  check: "success",
  done: "success",
  help: "question",
  faq: "question",
  attention: "warning",
  fail: "failure",
  missing: "failure",
  error: "danger",
  cite: "quote",
};

export const kindOf = (name: string): BoxKind | undefined => {
  if (Object.hasOwn(KINDS, name)) return name as BoxKind;
  return Object.hasOwn(ALIASES, name) ? ALIASES[name] : undefined;
};

export const kindNames = () => Object.keys(KINDS).join(", ");

/** GitHub zeigt `[!CAUTION]` rot, Material `!!! caution` orange */
export const variantOf = (kind: BoxKind, github: boolean): Variant => (github && kind === "caution" ? "danger" : KINDS[kind][0]);

export const titleOf = (kind: BoxKind, lang: string, titles: BoxTitles = {}) => titles[lang]?.[kind] ?? KINDS[kind][lang === "de" ? 2 : 1];
