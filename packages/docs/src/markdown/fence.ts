/** Codeblöcke in der Quelle erkennen: Darin wird nichts übersetzt. */
/** Auch hinter dem Zeichen eines Listenpunkts; nach ``` steht laut CommonMark kein weiteres `, sonst ist es Code im Text */
const FENCE = /^ *(?:(?:[-*+]|\d{1,9}[.)]) +)*(`{3,}(?=[^`]*$)|~{3,})/;

/** Der offene Codeblock nach dieser Zeile, "" außerhalb. */
export const fenceAfter = (line: string, fence: string) => {
  const marker = line.match(FENCE)?.[1];
  if (!marker) return fence;
  if (!fence) return marker;
  return marker.startsWith(fence) && line.trim() === marker ? "" : fence;
};
