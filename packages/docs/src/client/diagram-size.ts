/** Ein breites Diagramm schrumpft auf dem Handy nicht ins Unlesbare, sondern rollt seitlich (styles/content.css) */
export const keepReadable = (diagram: HTMLElement) => {
  const svg = diagram.querySelector("svg");
  const width = svg?.viewBox.baseVal?.width;
  if (!svg || !width) return;
  svg.style.setProperty("--dt-diagram", `${width}px`);
  // Was rollt, braucht den Fokus für die Pfeiltasten
  if (diagram.scrollWidth > diagram.clientWidth) diagram.tabIndex = 0;
  else diagram.removeAttribute("tabindex");
};
