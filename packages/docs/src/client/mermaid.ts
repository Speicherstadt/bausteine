import mermaid from "mermaid";
import { keepReadable } from "./diagram-size.ts";

const root = document.documentElement;
const diagrams = [...document.querySelectorAll<HTMLElement>("pre.mermaid")].map((element) => ({
  element,
  source: element.textContent ?? "",
}));

const currentTheme = () => (root.dataset.theme === "dark" ? "dark" : "neutral");

/** Zeichnet alle Diagramme in den Farben des gewählten Themas. */
const draw = async (theme: "dark" | "neutral") => {
  mermaid.initialize({
    startOnLoad: false,
    theme,
    // Die Schrift an den Pfeilen hätte im dunklen Thema nur 4,43:1 auf ihrem Grau
    themeVariables: theme === "dark" ? { edgeLabelBackground: "#4a4a4a" } : {},
    fontFamily: getComputedStyle(document.body).fontFamily,
  });
  diagrams.forEach(({ element, source }) => {
    element.textContent = source;
    element.removeAttribute("data-processed");
  });
  await mermaid.run({ nodes: diagrams.map(({ element }) => element) });
  diagrams.forEach(({ element }) => {
    keepReadable(element);
  });
};

/** Ob ein Diagramm rollt, ändert sich auch mit der Breite, etwa beim Drehen des Handys */
const resized = new ResizeObserver((entries) => {
  entries.forEach(({ target }) => {
    keepReadable(target as HTMLElement);
  });
});
diagrams.forEach(({ element }) => {
  resized.observe(element);
});

/** Wartet, bis das Thema ein anderes ist als das gezeichnete (auch wenn es schon eines ist). */
const themeChangedFrom = (drawn: string) =>
  new Promise<void>((resolve) => {
    const settle = () => {
      if (currentTheme() === drawn) return;
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(settle);
    observer.observe(root, { attributeFilter: ["data-theme"] });
    settle();
  });

/** Nacheinander, nie zwei Zeichnungen zugleich */
const follow = async (): Promise<never> => {
  const theme = currentTheme();
  await draw(theme);
  await themeChangedFrom(theme);
  return follow();
};

// Erst mit geladener Schrift zeichnen, sonst sind die Kästen zu schmal
await document.fonts.ready;
await follow();
