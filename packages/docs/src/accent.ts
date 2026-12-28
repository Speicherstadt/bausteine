/** Die Akzentfarbe des Projekts als Stil im Kopf, auf Wunsch auch für den Hauptknopf. */
export type Accent = {
  light: string;
  dark: string;
  /** Der Hauptknopf (.md-button--primary) in der Akzentfarbe statt schwarz oder weiß */
  button?: boolean;
};

/** Die Schrift auf dem Knopf: weiß im hellen Thema, im dunklen --sl-color-black (styles/tokens.css) */
const TEXT = { light: "#ffffff", dark: "#09090b" };

/** Relative Leuchtdichte nach WCAG; nur #rrggbb, sonst NaN */
const luminance = (color: string) => {
  const hex = /^#([0-9a-f]{6})$/i.exec(color)?.[1];
  if (!hex) return Number.NaN;
  const [red = 0, green = 0, blue = 0] = [0, 2, 4].map((at) => {
    const channel = Number.parseInt(hex.slice(at, at + 2), 16) / 255;
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

const contrast = (a: string, b: string) => {
  const [dark = 0, light = 0] = [luminance(a), luminance(b)].toSorted((x, y) => x - y);
  return (light + 0.05) / (dark + 0.05);
};

const assertReadable = (accent: Accent) => {
  for (const theme of ["light", "dark"] as const) {
    // NaN fällt auch durch
    if (!(contrast(accent[theme], TEXT[theme]) >= 4.5)) {
      throw new Error(`accent.${theme}: „${accent[theme]}“ braucht für den Knopf #rrggbb mit 4,5:1 zu ${TEXT[theme]}`);
    }
  }
};

/** Beim Überfahren etwas weiter weg von der Schrift, damit sie lesbar bleibt */
const BUTTON = ":root{--dt-button:var(--dt-accent);--dt-button-hover:color-mix(in oklab,var(--dt-accent) 85%,var(--sl-color-white));--dt-button-fade:1}";

export const accentStyle = (accent: Accent) => {
  if (accent.button) assertReadable(accent);
  const color = `:root{--dt-accent:${accent.dark}}:root[data-theme="light"]{--dt-accent:${accent.light}}`;
  return accent.button ? color + BUTTON.replace(":root{", ':root,:root[data-theme="light"]{') : color;
};
