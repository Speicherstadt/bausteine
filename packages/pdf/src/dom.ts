/*
 * Small DOM helpers for the parts that run in the browser. Styles go one property at a time through the style object:
 * a `style` attribute is blocked by a Content Security Policy without 'unsafe-inline' in style-src, and `cssText`
 * parses a declaration block, which CSP Level 3 ties to 'unsafe-eval'
 * (https://www.w3.org/TR/CSP3/#directive-style-src). Text is set as text, never as markup.
 */

export type Styles = ReadonlyArray<readonly [property: string, value: string]>;

export function setStyles(element: { style: Pick<CSSStyleDeclaration, "setProperty"> }, styles: Styles): void {
  for (const [property, value] of styles) element.style.setProperty(property, value);
}

/** An element with its class and, if given, its text */
export function create<K extends keyof HTMLElementTagNameMap>(
  doc: Pick<Document, "createElement">,
  tag: K,
  className: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const element = doc.createElement(tag);
  element.className = className;
  if (text !== undefined) element.textContent = text;
  return element;
}

/** Percent with three decimals: enough for a page several thousand pixels wide */
export const percent = (fraction: number): string => `${Math.round(fraction * 100_000) / 1000}%`;
