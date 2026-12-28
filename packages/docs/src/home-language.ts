/**
 * Die Startseite in der Sprache des Browsers: Wer die der ersten Sprache öffnet und eine andere angebotene bevorzugt,
 * landet auf deren Startseite. Eine Wahl im Sprachmenü (LanguageSelect.astro) gilt danach immer. Alle anderen Seiten
 * bleiben, damit geteilte Links dort ankommen, wo sie hinzeigen.
 */
import { scriptJson } from "./text.ts";

/** Schlüssel in localStorage; mehrere Websites können unter einer Domain liegen */
export const languageKey = (base: string) => `docs-language:${base || "/"}`;

/**
 * Die gespeicherte Wahl, sonst die erste angebotene Sprache des Browsers (Region egal). Steht so, wie sie ist, auch im
 * <head> der Startseite: Sie darf nichts außer ihren Argumenten benutzen.
 */
export const preferredLanguage = (offered: readonly string[], preferred: readonly string[], stored: string | null | undefined): string | undefined => {
  if (stored && offered.includes(stored)) return stored;
  return preferred.map((tag) => (tag.split("-")[0] ?? "").toLowerCase()).find((code) => offered.includes(code));
};

/** `homes`: Kürzel → Pfad der Startseite, die erste Sprache zuerst. Das Ziel kommt immer von dort. */
export const homeScript = ({ key, homes }: { key: string; homes: Readonly<Record<string, string>> }) => `(() => {
  const preferred = ${preferredLanguage.toString()};
  const homes = ${scriptJson(homes)};
  const offered = Object.keys(homes);
  let stored = null;
  try {
    stored = localStorage.getItem(${scriptJson(key)});
  } catch {}
  const lang = preferred(offered, navigator.languages || [navigator.language], stored);
  if (lang && lang !== offered[0]) location.replace(homes[lang] + location.search + location.hash);
})()`;
